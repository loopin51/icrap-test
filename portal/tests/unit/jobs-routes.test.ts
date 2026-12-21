import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/admin/guard", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/admin/guard")>()),
  requireActiveUser: vi.fn(),
  requireAdmin: vi.fn(),
}));
const mockReaderGet = vi.fn(async (_p: string): Promise<{ items: unknown[] }> => ({ items: [] }));
vi.mock("@/lib/k8s/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/k8s/client")>()),
  clusterConfig: vi.fn(() => ({ apiUrl: "https://k", token: "reader", caCert: "c" })),
  jobsClusterConfig: vi.fn(() => ({ apiUrl: "https://k", token: "jobs", caCert: "c" })),
  makeK8sClient: vi.fn((cfg: { token: string }) => ({ token: cfg.token, getJson: mockReaderGet })),
}));
vi.mock("@/lib/jobs/teams", () => ({ getTeam: vi.fn(), assignTeam: vi.fn() }));
vi.mock("@/lib/jobs/namespaces", () => ({
  listTeamNamespaces: vi.fn(async () => ["team-a", "team-b"]),
  listJobNamespaces: vi.fn(async () => ["admin", "team-a", "team-b"]),
}));
vi.mock("@/lib/jobs/list", () => ({ listJobs: vi.fn(async () => ({ jobs: [], degraded: [] })) }));
vi.mock("@/lib/jobs/submit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/jobs/submit")>()),
  submitJob: vi.fn(async () => ({ namespace: "team-a", name: "resnet-aaaaa" })),
}));
vi.mock("@/lib/jobs/actions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/jobs/actions")>()),
  cancelJob: vi.fn(async () => "deleted"),
  readJobLogs: vi.fn(async () => ({ lines: ["x"], reason: null })),
}));

import { requireActiveUser, requireAdmin } from "@/lib/admin/guard";
import { jobsClusterConfig, clusterConfig, K8sError } from "@/lib/k8s/client";
import { getTeam } from "@/lib/jobs/teams";
import { listJobNamespaces } from "@/lib/jobs/namespaces";
import { listJobs } from "@/lib/jobs/list";
import { submitJob, JobSubmitError } from "@/lib/jobs/submit";
import { cancelJob, readJobLogs, JobAccessError } from "@/lib/jobs/actions";
import { GET as listGET, POST as submitPOST } from "@/app/api/jobs/route";
import { GET as optionsGET } from "@/app/api/jobs/options/route";
import { DELETE as cancelDELETE } from "@/app/api/jobs/[ns]/[name]/route";
import { GET as logsGET } from "@/app/api/jobs/[ns]/[name]/logs/route";
import { GET as adminGET, POST as adminPOST } from "@/app/api/admin/jobs/route";

const asMock = (fn: unknown) => fn as unknown as ReturnType<typeof vi.fn>;
const USER = { ok: true, userId: "u1", email: "a@lab.local", profile: { role: "researcher" } };
const ADMIN = { ok: true, userId: "adm", email: "admin@lab.local", profile: { role: "admin" } };
const body = { name: "resnet", repo: "https://github.com/pytorch/examples", command: "python t.py" };
const post = (b: unknown) => new Request("http://x", { method: "POST", body: JSON.stringify(b) });
const p = (ns: string, name: string) => ({ params: { ns, name } });

beforeEach(() => {
  vi.clearAllMocks();
  asMock(requireActiveUser).mockResolvedValue(USER);
  asMock(requireAdmin).mockResolvedValue(ADMIN);
  asMock(getTeam).mockResolvedValue("team-a");
});

describe("공통", () => {
  it("미인증 401, 비활성 403 — 캐시 금지 헤더 포함", async () => {
    asMock(requireActiveUser).mockResolvedValueOnce({ ok: false, reason: "unauthenticated" });
    const r = await listGET();
    expect(r.status).toBe(401);
    expect(r.headers.get("Cache-Control")).toBe("no-store");
    asMock(requireActiveUser).mockResolvedValueOnce({ ok: false, reason: "inactive" });
    expect((await submitPOST(post(body))).status).toBe(403);
  });

  it("잡 토큰이 없으면 503 jobs_not_configured", async () => {
    asMock(jobsClusterConfig).mockReturnValueOnce(null);
    const r = await listGET();
    expect(r.status).toBe(503);
    expect((await r.json()).error).toBe("jobs_not_configured");
  });

  it("관리자 라우트는 requireAdmin 을 쓴다", async () => {
    asMock(requireAdmin).mockResolvedValueOnce({ ok: false, reason: "not_admin" });
    expect((await adminGET()).status).toBe(403);
  });

  it("관리자 제출 라우트도 비관리자면 403 — GET 만 덮으면 POST 쪽 게이트 누락을 놓친다", async () => {
    asMock(requireAdmin).mockResolvedValueOnce({ ok: false, reason: "not_admin" });
    expect((await adminPOST(post(body))).status).toBe(403);
  });
});

describe("GET /api/jobs", () => {
  it("본인 잡만, 모든 잡 ns(관리자 ns 포함)에서, 잡 토큰으로 조회한다 — 강등된 관리자도 예전 잡을 본다", async () => {
    const r = await listGET();
    expect(r.status).toBe(200);
    const [client, namespaces, ownerId] = asMock(listJobs).mock.calls[0];
    expect((client as { token: string }).token).toBe("jobs");
    expect(namespaces).toEqual(["admin", "team-a", "team-b"]);
    expect(ownerId).toBe("u1");
  });

  it("관리자 목록은 ownerId=null", async () => {
    await adminGET();
    expect(asMock(listJobs).mock.calls[0][2]).toBeNull();
  });

  it("팀 ns 조회 401 은 502 jobs_token_expired", async () => {
    asMock(listJobNamespaces).mockRejectedValueOnce(new K8sError(401, "Unauthorized"));
    const r = await listGET();
    expect(r.status).toBe(502);
    expect((await r.json()).error).toBe("jobs_token_expired");
  });

  it("읽기 토큰이 없어도 목록은 산다 — reader 가 먼저 만료돼도 돌고 있는 잡을 멈출 수 있어야 한다", async () => {
    asMock(clusterConfig).mockReturnValueOnce(null);
    const r = await listGET();
    expect(r.status).toBe(200);
    // 팀 ns 조회도 잡 토큰(writer)으로 한다.
    expect((asMock(listJobNamespaces).mock.calls[0][0] as { token: string }).token).toBe("jobs");
  });
});

describe("POST /api/jobs", () => {
  it("입력 오류는 400 bad_input", async () => {
    const r = await submitPOST(post({ ...body, repo: "ssh://x" }));
    expect(r.status).toBe(400);
    expect((await r.json()).error).toBe("bad_input");
  });

  it("팀 미배정 409", async () => {
    asMock(getTeam).mockResolvedValueOnce(null);
    expect((await submitPOST(post(body))).status).toBe(409);
  });

  it("배정된 팀이 batch-team ns 가 아니면 409 team_misconfigured", async () => {
    asMock(getTeam).mockResolvedValueOnce("team-z");
    const r = await submitPOST(post(body));
    expect(r.status).toBe(409);
    expect((await r.json()).error).toBe("team_misconfigured");
  });

  it("연구원 제출은 low·72시간으로 고정되고 본문의 priority·namespace 는 무시된다", async () => {
    const r = await submitPOST(post({ ...body, priority: "high", maxRuntimeHours: 168, namespace: "kube-system" }));
    expect(r.status).toBe(201);
    const a = asMock(submitJob).mock.calls[0][0];
    expect(a).toMatchObject({ team: "team-a", priority: "low", maxRuntimeHours: 72, actorUserId: "u1", actorEmail: "a@lab.local" });
    expect((a.writer as { token: string }).token).toBe("jobs");
    expect((a.reader as { token: string }).token).toBe("reader");
  });

  it("JobSubmitError 는 코드와 상태를 그대로 전달한다", async () => {
    asMock(submitJob).mockRejectedValueOnce(new JobSubmitError("shared_volume_unavailable", 409, "없음"));
    const r = await submitPOST(post(body));
    expect(r.status).toBe(409);
    expect(await r.json()).toEqual({ error: "shared_volume_unavailable", detail: "없음" });
  });

  it("관리자 제출은 priority·maxRuntimeHours 를 받는다", async () => {
    const r = await adminPOST(post({ ...body, priority: "high", maxRuntimeHours: 1 }));
    expect(r.status).toBe(201);
    expect(asMock(submitJob).mock.calls[0][0]).toMatchObject({ priority: "high", maxRuntimeHours: 1, actorUserId: "adm" });
  });

  it("팀 없는 관리자는 admin ns 로 제출된다(연구원 화면 경로도 같다)", async () => {
    asMock(requireActiveUser).mockResolvedValueOnce(ADMIN);
    asMock(getTeam).mockResolvedValueOnce(null);
    const r = await submitPOST(post(body));
    expect(r.status).toBe(201);
    expect(asMock(submitJob).mock.calls[0][0]).toMatchObject({ team: "admin", priority: "low", actorUserId: "adm" });
  });

  it("팀 없는 관리자의 관리자 화면 제출도 admin ns, priority 는 본문대로", async () => {
    asMock(getTeam).mockResolvedValueOnce(null);
    const r = await adminPOST(post({ ...body, priority: "high", maxRuntimeHours: 1 }));
    expect(r.status).toBe(201);
    expect(asMock(submitJob).mock.calls[0][0]).toMatchObject({ team: "admin", priority: "high" });
  });

  it("팀이 있는 관리자는 자기 팀으로 제출된다", async () => {
    asMock(getTeam).mockResolvedValueOnce("team-b");
    await adminPOST(post({ ...body, priority: "low", maxRuntimeHours: 1 }));
    expect(asMock(submitJob).mock.calls[0][0]).toMatchObject({ team: "team-b" });
  });

  it("관리자 ns 가 클러스터에 없으면(terraform 미적용) 409 team_misconfigured 와 관리자 문구", async () => {
    asMock(getTeam).mockResolvedValueOnce(null);
    asMock(listJobNamespaces).mockResolvedValueOnce(["team-a", "team-b"]);
    const r = await adminPOST(post({ ...body, priority: "low", maxRuntimeHours: 1 }));
    expect(r.status).toBe(409);
    const b = await r.json();
    expect(b.error).toBe("team_misconfigured");
    expect(b.detail).toContain("관리자 잡 네임스페이스");
    expect(asMock(submitJob)).not.toHaveBeenCalled();
  });

  it("팀 조회 DB 실패는 500 team_lookup_failed", async () => {
    asMock(getTeam).mockRejectedValueOnce(new Error("db down"));
    expect((await submitPOST(post(body))).status).toBe(500);
  });
});

describe("DELETE /api/jobs/[ns]/[name]", () => {
  it("k8s 이름 규칙에 어긋나면 404 이고 아무것도 부르지 않는다", async () => {
    expect((await cancelDELETE(new Request("http://x"), p("..", "x"))).status).toBe(404);
    expect(asMock(cancelJob)).not.toHaveBeenCalled();
  });

  it("팀 ns 가 아니면 404 — RBAC 에 경계를 맡기지 않는다", async () => {
    expect((await cancelDELETE(new Request("http://x"), p("kube-system", "coredns"))).status).toBe(404);
    expect(asMock(cancelJob)).not.toHaveBeenCalled();
  });

  it("소유자 판정은 actions 에 맡기고 관리자 여부를 넘긴다", async () => {
    const r = await cancelDELETE(new Request("http://x"), p("team-a", "resnet-aaaaa"));
    expect(r.status).toBe(200);
    expect(asMock(cancelJob).mock.calls[0].slice(1)).toEqual(["team-a", "resnet-aaaaa", { userId: "u1", email: "a@lab.local", isAdmin: false }]);
  });

  it("연구원이 admin ns 경로로 와도 경로 확인은 통과하고 소유자 확인은 cancelJob 에 맡긴다(isAdmin:false)", async () => {
    await cancelDELETE(new Request("http://x"), p("admin", "x-abc12"));
    expect(asMock(cancelJob).mock.calls[0].slice(1)).toEqual(["admin", "x-abc12", { userId: "u1", email: "a@lab.local", isAdmin: false }]);
  });

  it("남의 잡·없는 잡은 구분되지 않는다 — 403 이 아니라 404 (존재 여부 노출 방지)", async () => {
    asMock(cancelJob).mockRejectedValueOnce(new JobAccessError("x"));
    const r = await cancelDELETE(new Request("http://x"), p("team-a", "resnet-aaaaa"));
    expect(r.status).toBe(404);
    expect(await r.json()).toEqual({ error: "not_found" });
  });
});

describe("GET logs", () => {
  it("컨테이너 기본값은 main, 목록 밖이면 400", async () => {
    await logsGET(new Request("http://x/logs"), p("team-a", "resnet-aaaaa"));
    expect(asMock(readJobLogs).mock.calls[0][3]).toBe("main");
    expect((await logsGET(new Request("http://x/logs?container=sidecar"), p("team-a", "resnet-aaaaa"))).status).toBe(400);
  });

  it("없는 잡 404", async () => {
    asMock(readJobLogs).mockRejectedValueOnce(new JobAccessError("x"));
    expect((await logsGET(new Request("http://x/logs?container=git-clone"), p("team-a", "resnet-aaaaa"))).status).toBe(404);
  });
});

describe("GET /api/jobs/options", () => {
  it("팀·카탈로그·GPU 클래스·cordon 수·잡 토큰 남은 일수를 준다", async () => {
    mockReaderGet.mockResolvedValueOnce({ items: [{ metadata: { labels: { "lab.gpu/class": "rtx5080-16g" } }, spec: { unschedulable: true }, status: { allocatable: { "nvidia.com/gpu": "2" } } }] });
    const r = await optionsGET();
    expect(r.status).toBe(200);
    const o = await r.json();
    expect(o.team).toBe("team-a");
    expect(o.queue).toBe("team");
    expect(o.images.length).toBeGreaterThan(0);
    expect(o.gpuClasses).toEqual([{ gpuClass: "rtx5080-16g", nodes: 1, maxGpusPerNode: 2, cordonedNodes: 1 }]);
    expect(o.cordonedGpuNodes).toBe(1);
    expect(o).toHaveProperty("tokenDaysRemaining");
  });

  it("팀 없는 관리자는 team=admin, queue=admin 을 받는다", async () => {
    asMock(requireActiveUser).mockResolvedValueOnce(ADMIN);
    asMock(getTeam).mockResolvedValueOnce(null);
    mockReaderGet.mockResolvedValueOnce({ items: [] });
    const o = await (await optionsGET()).json();
    expect(o).toMatchObject({ team: "admin", queue: "admin" });
  });

  it("팀 없는 연구원은 team=null, queue=null", async () => {
    asMock(getTeam).mockResolvedValueOnce(null);
    mockReaderGet.mockResolvedValueOnce({ items: [] });
    const o = await (await optionsGET()).json();
    expect(o).toMatchObject({ team: null, queue: null });
  });

  it("노드를 못 읽으면 gpuClasses=null — 화면이 GPU 제출을 막는다", async () => {
    mockReaderGet.mockRejectedValueOnce(new Error("x"));
    const o = await (await optionsGET()).json();
    expect(o.gpuClasses).toBeNull();
    expect(o.cordonedGpuNodes).toBeNull();
  });
});

// 업스트림(k8s·Postgres) 원문은 로그에만, 응답에는 코드와 우리 문구만. 연구원이 부르는 라우트다.
describe("업스트림 원문은 응답에 싣지 않는다", () => {
  const LEAK = 'jobs.batch is forbidden: User "system:serviceaccount:team-a:portal-jobs" cannot list at https://100.100.1.10:6443 (SELECT * FROM platform.team_membership)';
  const expectNoLeak = (body: unknown) => {
    const text = JSON.stringify(body);
    for (const frag of ["100.73", "serviceaccount", "portal-jobs", "SELECT", "platform."]) expect(text).not.toContain(frag);
  };
  let log: ReturnType<typeof vi.spyOn>;
  beforeEach(() => { log = vi.spyOn(console, "error").mockImplementation(() => {}); });
  afterEach(() => { log.mockRestore(); });

  it("목록: K8sError 500 → cluster_unreachable + 고정 문구, 원문은 로그, no-store 유지", async () => {
    asMock(listJobNamespaces).mockRejectedValueOnce(new K8sError(500, LEAK));
    const r = await listGET();
    const b = await r.json();
    expect(r.status).toBe(502);
    expect(b).toEqual({ error: "cluster_unreachable", detail: expect.stringContaining("클러스터") });
    expectNoLeak(b);
    expect(r.headers.get("Cache-Control")).toBe("no-store");
    expect(log).toHaveBeenCalledWith(expect.stringContaining("[api/jobs]"), LEAK);
  });

  it("목록: 401·403 → jobs_token_expired + 고정 문구", async () => {
    asMock(listJobNamespaces).mockRejectedValueOnce(new K8sError(403, LEAK));
    const b = await (await listGET()).json();
    expect(b.error).toBe("jobs_token_expired");
    expectNoLeak(b);
  });

  it("관리자 목록·취소·로그도 같다", async () => {
    asMock(listJobNamespaces).mockRejectedValueOnce(new K8sError(500, LEAK));
    expectNoLeak(await (await adminGET()).json());
    asMock(cancelJob).mockRejectedValueOnce(new K8sError(500, LEAK));
    const c = await cancelDELETE(new Request("http://x"), p("team-a", "resnet-aaaaa"));
    expect(c.status).toBe(502);
    expectNoLeak(await c.json());
    asMock(readJobLogs).mockRejectedValueOnce(new K8sError(500, LEAK));
    expectNoLeak(await (await logsGET(new Request("http://x/logs"), p("team-a", "resnet-aaaaa"))).json());
  });

  it("k8s 가 아닌 예기치 못한 오류 → internal + 고정 문구 (취소·로그)", async () => {
    asMock(cancelJob).mockRejectedValueOnce(new Error(LEAK));
    const c = await cancelDELETE(new Request("http://x"), p("team-a", "resnet-aaaaa"));
    expect(c.status).toBe(500);
    const cb = await c.json();
    expect(cb.error).toBe("internal");
    expectNoLeak(cb);
    asMock(readJobLogs).mockRejectedValueOnce(new Error(LEAK));
    expectNoLeak(await (await logsGET(new Request("http://x/logs"), p("team-a", "resnet-aaaaa"))).json());
  });

  it("팀 조회 DB 실패 → team_lookup_failed + 고정 문구 (제출·options)", async () => {
    asMock(getTeam).mockRejectedValueOnce(new Error(LEAK));
    const r = await submitPOST(post(body));
    expect(r.status).toBe(500);
    const b = await r.json();
    expect(b.error).toBe("team_lookup_failed");
    expectNoLeak(b);
    asMock(getTeam).mockRejectedValueOnce(new Error(LEAK));
    const o = await optionsGET();
    expect(o.status).toBe(500);
    expectNoLeak(await o.json());
  });

  it("제출: job_rejected 는 우리 문구만 싣고 k8s 원문(upstream)은 로그로", async () => {
    asMock(submitJob).mockRejectedValueOnce(new JobSubmitError("job_rejected", 502, "클러스터가 잡을 거부했습니다", LEAK));
    const r = await submitPOST(post(body));
    expect(r.status).toBe(502);
    const b = await r.json();
    expect(b).toEqual({ error: "job_rejected", detail: "클러스터가 잡을 거부했습니다" });
    expectNoLeak(b);
    expect(log).toHaveBeenCalledWith("[api/jobs] job_rejected:", LEAK);
  });

  it("제출: 우리 도메인 메시지(검증·팀 설정·공유 볼륨 등)는 그대로 전달한다", async () => {
    const bad = await (await submitPOST(post({ ...body, repo: "ssh://x" }))).json();
    expect(bad.error).toBe("bad_input");
    expect(bad.detail).toEqual(expect.any(String));
    expect(bad.detail.length).toBeGreaterThan(0);

    asMock(getTeam).mockResolvedValueOnce("team-z");
    expect(await (await submitPOST(post(body))).json()).toEqual({ error: "team_misconfigured", detail: "배정된 팀 team-z 의 네임스페이스가 없습니다" });

    asMock(submitJob).mockRejectedValueOnce(new JobSubmitError("no_gpu_class_available", 400, "조건(GPU 장수·VRAM·이미지)을 만족하는 GPU 노드가 없습니다"));
    expect((await (await submitPOST(post(body))).json()).detail).toContain("GPU 노드가 없습니다");
  });

  it("제출: submitJob 이 던진 K8sError·일반 오류도 고정 문구", async () => {
    asMock(submitJob).mockRejectedValueOnce(new K8sError(500, LEAK));
    expectNoLeak(await (await submitPOST(post(body))).json());
    asMock(submitJob).mockRejectedValueOnce(new Error(LEAK));
    const r = await submitPOST(post(body));
    expect(r.status).toBe(500);
    const b = await r.json();
    expect(b.error).toBe("internal");
    expectNoLeak(b);
  });
});
