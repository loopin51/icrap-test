import { describe, it, expect, vi, beforeEach } from "vitest";

const recordAudit = vi.fn(async (_e: unknown) => {});
const withAudit = vi.fn(async (_e: unknown, fn: () => Promise<unknown>) => fn());
vi.mock("@/lib/admin/audit", () => ({
  recordAudit: (e: never) => recordAudit(e),
  withAudit: (e: never, fn: () => Promise<unknown>) => withAudit(e, fn),
}));

type ArchivedLogResult = { found: boolean; present: boolean; log: { lines: string[]; truncated: boolean; notStarted?: boolean } | null };
const loadArchivedLog = vi.fn(async (_uid: string, _c: string): Promise<ArchivedLogResult> => ({ found: false, present: false, log: null }));
vi.mock("@/lib/jobs/pod-archive", () => ({ loadArchivedLog: (u: string, c: string) => loadArchivedLog(u, c) }));

import { cancelJob, readJobLogs, JobAccessError } from "@/lib/jobs/actions";
import { K8sError } from "@/lib/k8s/client";

const OWNER = { userId: "u1", email: "a@lab.local", isAdmin: false };
const OTHER = { userId: "u2", email: "b@lab.local", isAdmin: false };
const ADMIN = { userId: "adm", email: "admin@lab.local", isAdmin: true };
const JOB = { metadata: { name: "j-aaaaa", labels: { "lab.owner": "u1" } } };

function writer(job: unknown = JOB, pods: unknown = { items: [] }) {
  return {
    getJson: vi.fn(async (p: string) => {
      if (p.includes("/jobs/")) { if (job instanceof Error) throw job; return job; }
      return pods;
    }),
    postJson: vi.fn(),
    deleteJson: vi.fn(async (_p: string) => ({})),
    getText: vi.fn(async (_p: string) => "l1\nl2\n"),
  };
}

beforeEach(() => { recordAudit.mockClear(); withAudit.mockClear(); });

describe("cancelJob", () => {
  it("소유자는 감사 기록 안에서 Background 로 삭제한다", async () => {
    const w = writer();
    expect(await cancelJob(w as never, "team-a", "j-aaaaa", OWNER)).toBe("deleted");
    expect(w.deleteJson.mock.calls[0][0]).toBe("/apis/batch/v1/namespaces/team-a/jobs/j-aaaaa?propagationPolicy=Background");
    expect(withAudit.mock.calls[0][0]).toMatchObject({ action: "job_cancel", targetType: "job", targetId: "team-a/j-aaaaa" });
  });

  it("남의 잡은 지우지 않고 없는 잡과 같은 already_gone 을 준다 — 시도는 감사에 남는다", async () => {
    const w = writer();
    expect(await cancelJob(w as never, "team-a", "j-aaaaa", OTHER)).toBe("already_gone");
    expect(w.deleteJson).not.toHaveBeenCalled();
    expect(withAudit).not.toHaveBeenCalled();
    expect(recordAudit.mock.calls[0][0]).toMatchObject({ action: "job_cancel", detail: { result: "not_owner", actorEmail: OTHER.email } });
  });

  it("관리자는 남의 잡도 지운다", async () => {
    expect(await cancelJob(writer() as never, "team-a", "j-aaaaa", ADMIN)).toBe("deleted");
  });

  it("이미 없으면 already_gone 이고 기록을 남긴다 — TTL 로 사라지는 경우가 흔하다", async () => {
    const w = writer(new K8sError(404, "not found"));
    expect(await cancelJob(w as never, "team-a", "j-aaaaa", OWNER)).toBe("already_gone");
    expect(recordAudit.mock.calls[0][0]).toMatchObject({ action: "job_cancel", detail: { result: "already_gone" } });
  });

  it("조회와 삭제 사이에 사라져도(삭제 404) 성공", async () => {
    const w = writer();
    w.deleteJson.mockRejectedValueOnce(new K8sError(404, "gone"));
    expect(await cancelJob(w as never, "team-a", "j-aaaaa", OWNER)).toBe("deleted");
  });

  it("조회 401 은 그대로 올린다", async () => {
    await expect(cancelJob(writer(new K8sError(401, "x")) as never, "team-a", "j-aaaaa", OWNER)).rejects.toBeInstanceOf(K8sError);
  });

  it("auditExtra 를 감사 detail 에 덧붙인다 — 기존 키(actorEmail 등)는 덮지 않는다", async () => {
    await cancelJob(writer() as never, "team-a", "j-aaaaa", OWNER, { via: "api", tokenId: "t1", tokenName: "ci" });
    expect(withAudit.mock.calls[0][0]).toMatchObject({
      detail: { via: "api", tokenId: "t1", tokenName: "ci", actorEmail: OWNER.email },
    });
  });

  it("이미 없는 경우에도 auditExtra 를 detail 에 덧붙인다", async () => {
    const w = writer(new K8sError(404, "not found"));
    await cancelJob(w as never, "team-a", "j-aaaaa", OWNER, { via: "api", tokenId: "t1" });
    expect(recordAudit.mock.calls[0][0]).toMatchObject({
      detail: { via: "api", tokenId: "t1", result: "already_gone" },
    });
  });
});

describe("readJobLogs", () => {
  const pods = { items: [{ metadata: { name: "j-aaaaa-old", creationTimestamp: "2026-09-15T01:00:00Z" } }, { metadata: { name: "j-aaaaa-new", creationTimestamp: "2026-09-15T02:00:00Z" } }] };

  it("가장 최근 파드의 지정 컨테이너 마지막 500줄", async () => {
    const w = writer(JOB, pods);
    expect(await readJobLogs(w as never, "team-a", "j-aaaaa", "git-clone", OWNER)).toEqual({ lines: ["l1", "l2"], reason: null, truncated: false });
    expect(w.getText.mock.calls[0][0]).toBe("/api/v1/namespaces/team-a/pods/j-aaaaa-new/log?container=git-clone&tailLines=500&limitBytes=1048576");
    expect(decodeURIComponent(w.getJson.mock.calls[1][0] as string)).toContain("labelSelector=batch.kubernetes.io/job-name=j-aaaaa");
  });

  it("파드가 없으면 no_pod", async () => {
    expect(await readJobLogs(writer() as never, "team-a", "j-aaaaa", "main", OWNER)).toEqual({ lines: null, reason: "no_pod", truncated: false });
  });

  describe("끝난 잡의 파드가 정리된 뒤(pod-gc)", () => {
    const DONE = { metadata: { name: "j-aaaaa", uid: "ju1", labels: { "lab.owner": "u1" } }, status: { conditions: [{ type: "Complete", status: "True" }], completionTime: "2026-10-20T01:00:00Z" } };

    it("보관된 로그 꼬리를 요청한 줄 수만큼 준다", async () => {
      loadArchivedLog.mockResolvedValueOnce({ found: true, present: true, log: { lines: ["a", "b", "c"], truncated: false } });
      expect(await readJobLogs(writer(DONE) as never, "team-a", "j-aaaaa", "main", OWNER, 2)).toEqual({ lines: ["b", "c"], reason: null, truncated: false });
      expect(loadArchivedLog).toHaveBeenLastCalledWith("ju1", "main");
    });

    it("보관할 때 잘렸고 그보다 많이 요청하면 truncated", async () => {
      loadArchivedLog.mockResolvedValueOnce({ found: true, present: true, log: { lines: ["a", "b"], truncated: true } });
      expect((await readJobLogs(writer(DONE) as never, "team-a", "j-aaaaa", "main", OWNER, 500)).truncated).toBe(true);
    });

    it("보관할 때 로그를 못 읽었으면 log_unavailable", async () => {
      loadArchivedLog.mockResolvedValueOnce({ found: true, present: true, log: null });
      expect(await readJobLogs(writer(DONE) as never, "team-a", "j-aaaaa", "main", OWNER)).toEqual({ lines: null, reason: "log_unavailable", truncated: false });
    });

    it("시작하지 못했거나 파드에 없던 컨테이너는 container_not_started", async () => {
      loadArchivedLog.mockResolvedValueOnce({ found: true, present: true, log: { lines: [], truncated: false, notStarted: true } });
      expect((await readJobLogs(writer(DONE) as never, "team-a", "j-aaaaa", "uv-install", OWNER)).reason).toBe("container_not_started");
      loadArchivedLog.mockResolvedValueOnce({ found: true, present: false, log: null });
      expect((await readJobLogs(writer(DONE) as never, "team-a", "j-aaaaa", "uv-install", OWNER)).reason).toBe("container_not_started");
    });

    it("보관본을 못 읽으면(DB 오류) 500 이 아니라 no_pod", async () => {
      loadArchivedLog.mockRejectedValueOnce(new Error("relation does not exist"));
      expect((await readJobLogs(writer(DONE) as never, "team-a", "j-aaaaa", "main", OWNER)).reason).toBe("no_pod");
    });

    it("보관본이 없으면 no_pod", async () => {
      expect((await readJobLogs(writer(DONE) as never, "team-a", "j-aaaaa", "main", OWNER)).reason).toBe("no_pod");
    });

    it("끝나지 않은 잡은 보관본을 찾지 않는다", async () => {
      loadArchivedLog.mockClear();
      await readJobLogs(writer() as never, "team-a", "j-aaaaa", "main", OWNER);
      expect(loadArchivedLog).not.toHaveBeenCalled();
    });
  });

  it("컨테이너가 아직 시작 전(400)이면 container_not_started", async () => {
    const w = writer(JOB, pods);
    w.getText.mockRejectedValueOnce(new K8sError(400, "container main is waiting to start"));
    expect(await readJobLogs(w as never, "team-a", "j-aaaaa", "main", OWNER)).toEqual({ lines: null, reason: "container_not_started", truncated: false });
  });

  it("한도에 닿으면 줄 수를 줄여 다시 읽어 가장 최근 줄이 살아남게 하고 잘림을 알린다", async () => {
    const big = "x".repeat(1048576);
    const w = writer(JOB, pods);
    w.getText.mockImplementation(async (p: string) => (p.includes("tailLines=500&") || p.includes("tailLines=125&") ? big : "old\nnewest\n"));
    const r = await readJobLogs(w as never, "team-a", "j-aaaaa", "main", OWNER);
    expect(w.getText.mock.calls.map((c) => /tailLines=(\d+)/.exec(c[0] as string)![1])).toEqual(["500", "125", "31"]);
    expect(r).toEqual({ lines: ["old", "newest"], reason: null, truncated: true });
  });

  it("줄 하나가 한도를 넘어도 무한히 되풀이하지 않는다(최소 줄 수에서 멈춘다)", async () => {
    const w = writer(JOB, pods);
    w.getText.mockResolvedValue("y".repeat(1048576));
    const r = await readJobLogs(w as never, "team-a", "j-aaaaa", "main", OWNER);
    expect(r.truncated).toBe(true);
    expect(w.getText.mock.calls.length).toBeLessThanOrEqual(6);
  });

  it("호출자가 고른 줄 수로 읽는다(/api/v1). 상한을 넘으면 상한으로 줄인다", async () => {
    const w = writer(JOB, pods);
    await readJobLogs(w as never, "team-a", "j-aaaaa", "uv-install", OWNER, 2000);
    expect(w.getText.mock.calls[0][0]).toBe("/api/v1/namespaces/team-a/pods/j-aaaaa-new/log?container=uv-install&tailLines=2000&limitBytes=1048576");
    await readJobLogs(w as never, "team-a", "j-aaaaa", "main", OWNER, 999999);
    expect(w.getText.mock.calls[1][0]).toContain("tailLines=5000&");
  });

  it("작은 줄 수에서 한도에 닿으면 그 줄 수에서 멈추고, 줄이지 않았으면 잘림이 아니다", async () => {
    const w = writer(JOB, pods);
    w.getText.mockResolvedValue("y".repeat(1048576));
    expect((await readJobLogs(w as never, "team-a", "j-aaaaa", "main", OWNER, 2)).truncated).toBe(true);
    expect(w.getText).toHaveBeenCalledTimes(1);
    w.getText.mockReset(); w.getText.mockResolvedValue("a\nb\n");
    expect(await readJobLogs(w as never, "team-a", "j-aaaaa", "main", OWNER, 2)).toEqual({ lines: ["a", "b"], reason: null, truncated: false });
  });

  it("한도 미만이면 truncated 가 아니다", async () => {
    const w = writer(JOB, pods);
    w.getText.mockResolvedValue("a\nb\n");
    expect((await readJobLogs(w as never, "team-a", "j-aaaaa", "main", OWNER)).truncated).toBe(false);
    expect(w.getText).toHaveBeenCalledTimes(1);
  });

  it("남의 잡과 없는 잡은 같은 404 다(메시지까지)", async () => {
    const mine = await readJobLogs(writer(JOB, pods) as never, "team-a", "j-aaaaa", "main", OTHER).catch((e) => e);
    const gone = await readJobLogs(writer(new K8sError(404, "x")) as never, "team-a", "j-aaaaa", "main", OWNER).catch((e) => e);
    expect(mine).toBeInstanceOf(JobAccessError);
    expect(mine).toMatchObject({ status: 404 });
    expect(gone).toMatchObject({ status: 404, message: mine.message });
  });
});
