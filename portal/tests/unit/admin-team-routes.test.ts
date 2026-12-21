import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/admin/guard", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/admin/guard")>()),
  requireAdmin: vi.fn(),
}));
vi.mock("@/lib/admin/users", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/admin/users")>()),
  updateUser: vi.fn(),
}));
vi.mock("@/lib/admin/delete-user", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/admin/delete-user")>()),
  deleteUser: vi.fn(),
}));
vi.mock("@/lib/http", () => ({ adminCoder: vi.fn(), userCoder: vi.fn() }));
vi.mock("@/lib/jobs/teams", () => ({ assignTeam: vi.fn(async () => {}), getTeam: vi.fn() }));
vi.mock("@/lib/jobs/team-roster", () => ({ syncTeamRosterQuietly: vi.fn(async () => ({ ok: true, changed: 1 })) }));
const mockGetJson = vi.fn(async (_path: string) => ({ items: [{ metadata: { name: "team-a" } }, { metadata: { name: "team-b" } }] }));
// 왜 importOriginal 스프레드인가: PATCH 라우트가 전이적으로 import 하는 모듈이 이 파일의
// 다른 export(K8sError 등)를 쓰면 부분 목이 통째로 깨진다. tests/unit/admin-routes.test.ts
// 가 같은 이유로 이 패턴을 쓴다.
vi.mock("@/lib/k8s/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/k8s/client")>()),
  clusterConfig: vi.fn(() => ({ apiUrl: "https://k8s.test:6443", token: "t", caCert: "c" })),
  jobsClusterConfig: vi.fn(() => null),
  makeK8sClient: vi.fn(() => ({ getJson: mockGetJson })),
}));

vi.mock("@/lib/workspace-policy", () => ({ syncWorkspacePolicyQuietly: vi.fn(async () => ({ ok: true, changed: 0 })) }));
import { requireAdmin } from "@/lib/admin/guard";
import { updateUser } from "@/lib/admin/users";
import { assignTeam } from "@/lib/jobs/teams";
import { syncTeamRosterQuietly } from "@/lib/jobs/team-roster";
import { clusterConfig, jobsClusterConfig, makeK8sClient } from "@/lib/k8s/client";
import { PATCH } from "@/app/api/admin/users/[id]/route";

const asMock = (fn: unknown) => fn as unknown as ReturnType<typeof vi.fn>;
const patchReq = (body: unknown) => new Request("http://x", { method: "PATCH", body: JSON.stringify(body) });
const ctx = { params: { id: "u2" } };

beforeEach(() => {
  vi.clearAllMocks();
  asMock(requireAdmin).mockResolvedValue({ ok: true, userId: "admin-1", email: "admin@lab.local", profile: { role: "admin" } });
});

describe("PATCH /api/admin/users/[id] — team", () => {
  it("존재하는 팀이면 배정하고, 다른 필드가 없으면 updateUser 를 부르지 않는다", async () => {
    const res = await PATCH(patchReq({ team: "team-b" }), ctx);
    expect(res.status).toBe(200);
    expect(asMock(assignTeam)).toHaveBeenCalledWith("admin-1", "admin@lab.local", "u2", "team-b");
    expect(asMock(updateUser)).not.toHaveBeenCalled();
  });

  it("배정한 뒤 워크스페이스 팀 명부를 맞춘다", async () => {
    const res = await PATCH(patchReq({ team: "team-b" }), ctx);
    expect(await res.json()).toEqual({ ok: true });
    expect(asMock(syncTeamRosterQuietly)).toHaveBeenCalledTimes(1);
    expect(asMock(assignTeam).mock.invocationCallOrder[0]).toBeLessThan(asMock(syncTeamRosterQuietly).mock.invocationCallOrder[0]);
  });

  it("명부 갱신이 실패해도 배정은 성공이고, 실패를 degraded 로 알린다", async () => {
    asMock(syncTeamRosterQuietly).mockResolvedValueOnce({ ok: false, reason: "forbidden" });
    const res = await PATCH(patchReq({ team: null }), ctx);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.degraded).toEqual(["roster"]);
    expect(asMock(assignTeam)).toHaveBeenCalledWith("admin-1", "admin@lab.local", "u2", null);
  });

  it("관리자 본인에게도 팀을 배정할 수 있다 — 자기 권한 변경 금지 규칙과 무관하다", async () => {
    const res = await PATCH(patchReq({ team: "team-a" }), { params: { id: "admin-1" } });
    expect(res.status).toBe(200);
    expect(asMock(assignTeam)).toHaveBeenCalledWith("admin-1", "admin@lab.local", "admin-1", "team-a");
  });

  it("k8s 에 없는 팀은 400 이고 배정하지 않는다", async () => {
    const res = await PATCH(patchReq({ team: "team-z" }), ctx);
    expect(res.status).toBe(400);
    expect(asMock(assignTeam)).not.toHaveBeenCalled();
  });

  it("문자열도 null 도 아니면 400", async () => {
    expect((await PATCH(patchReq({ team: 3 }), ctx)).status).toBe(400);
  });

  it("해제(null)는 k8s 를 보지 않는다", async () => {
    const res = await PATCH(patchReq({ team: null }), ctx);
    expect(res.status).toBe(200);
    expect(mockGetJson).not.toHaveBeenCalled();
    expect(asMock(assignTeam)).toHaveBeenCalledWith("admin-1", "admin@lab.local", "u2", null);
  });

  it("클러스터 설정이 없으면 503 — 팀 존재를 확인할 수 없으면 배정하지 않는다", async () => {
    asMock(clusterConfig).mockReturnValueOnce(null);
    expect((await PATCH(patchReq({ team: "team-a" }), ctx)).status).toBe(503);
    expect(asMock(assignTeam)).not.toHaveBeenCalled();
  });

  it("k8s 조회 실패는 502", async () => {
    mockGetJson.mockRejectedValueOnce(new Error("boom"));
    expect((await PATCH(patchReq({ team: "team-a" }), ctx)).status).toBe(502);
  });

  it("DB 실패는 500", async () => {
    asMock(assignTeam).mockRejectedValueOnce(new Error("db down"));
    expect((await PATCH(patchReq({ team: "team-a" }), ctx)).status).toBe(500);
  });

  it("다른 필드가 함께 오면 팀을 먼저 배정하고 updateUser 로 이어간다", async () => {
    asMock(updateUser).mockResolvedValue({ coderUserId: null, email: "b@lab.local", before: "active", after: "active" });
    const res = await PATCH(patchReq({ team: "team-a", role: "admin" }), ctx);
    expect(res.status).toBe(200);
    expect(asMock(assignTeam)).toHaveBeenCalled();
    expect(asMock(updateUser).mock.calls[0][3]).toEqual({ role: "admin", status: undefined, expiresAt: undefined });
  });

  it("잡 토큰이 있으면 그것으로 팀을 대조한다 — 읽기 토큰이 먼저 만료돼도 배정이 살아야 한다(F2)", async () => {
    const jobsCfg = { apiUrl: "https://k8s.test:6443", token: "jobs", caCert: "c" };
    asMock(jobsClusterConfig).mockReturnValueOnce(jobsCfg);
    asMock(clusterConfig).mockReturnValueOnce(null);
    expect((await PATCH(patchReq({ team: "team-a" }), ctx)).status).toBe(200);
    expect(asMock(makeK8sClient)).toHaveBeenCalledWith(jobsCfg);
  });
});

describe("PATCH /api/admin/users/[id] — role", () => {
  it("역할을 바꾸면 면제 명부와 팀 명부를 함께 맞춘다(팀 없는 관리자의 /shared)", async () => {
    asMock(updateUser).mockResolvedValue({ coderUserId: "c2", email: "x@lab.local", before: "active", after: "active" });
    const res = await PATCH(patchReq({ role: "admin" }), ctx);
    expect(res.status).toBe(200);
    const { syncWorkspacePolicyQuietly } = await import("@/lib/workspace-policy");
    expect(asMock(syncWorkspacePolicyQuietly)).toHaveBeenCalledTimes(1);
    expect(asMock(syncTeamRosterQuietly)).toHaveBeenCalledTimes(1);
  });
  it("역할을 바꾸지 않으면 팀 명부를 건드리지 않는다", async () => {
    asMock(updateUser).mockResolvedValue({ coderUserId: "c2", email: "x@lab.local", before: "active", after: "active" });
    await PATCH(patchReq({ expiresAt: null }), ctx);
    expect(asMock(syncTeamRosterQuietly)).not.toHaveBeenCalled();
  });
});
