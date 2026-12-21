import { describe, it, expect, vi, beforeEach } from "vitest";

const audits: Array<{ entry: Record<string, unknown>; ok: boolean }> = [];
vi.mock("@/lib/admin/audit", () => ({
  withAudit: async (entry: Record<string, unknown>, fn: () => Promise<unknown>) => {
    try { const r = await fn(); audits.push({ entry, ok: true }); return r; } catch (e) { audits.push({ entry, ok: false }); throw e; }
  },
}));

import { runJobPodGc, reapable, resetJobPodGcState, JOB_POD_GRACE_MS, LOG_GIVE_UP_MS, type JobPodGcDeps } from "@/lib/jobs/pod-gc";
import { K8sError } from "@/lib/k8s/client";
import type { RawJob, RawPod } from "@/lib/jobs/types";

const NOW = new Date("2026-10-20T12:00:00Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();

function job(name: string, opts: { uid?: string; finished?: string | null; failed?: boolean; portal?: boolean } = {}): RawJob {
  const finished = opts.finished === undefined ? ago(2 * 3600_000) : opts.finished;
  const conds = finished ? [{ type: opts.failed ? "Failed" : "Complete", status: "True", lastTransitionTime: finished }] : [];
  return {
    metadata: { name, uid: opts.uid ?? `uid-${name}`, labels: opts.portal === false ? { app: "ese" } : { "lab.job/managed-by": "portal" } },
    status: { conditions: conds, completionTime: finished && !opts.failed ? finished : undefined },
  } as RawJob;
}

function pod(name: string, jobUid: string, phase = "Succeeded", created = ago(3 * 3600_000)): RawPod {
  return {
    metadata: { name, uid: `pu-${name}`, creationTimestamp: created, labels: { "batch.kubernetes.io/controller-uid": jobUid } },
    status: { phase, containerStatuses: [{ name: "main", state: { terminated: { exitCode: 0 } } }], initContainerStatuses: [{ name: "git-clone", state: { terminated: { exitCode: 0 } } }] },
  };
}

function cluster(jobs: RawJob[], pods: RawPod[], opts: { logError?: Error; deleteError?: Error } = {}) {
  return {
    getJson: vi.fn(async (p: string) => {
      if (p.startsWith("/api/v1/namespaces?")) return { items: [{ metadata: { name: "team-b" } }] };
      if (p.includes("/jobs")) return { items: jobs };
      if (p.endsWith("/pods")) return { items: pods };
      throw new Error(`unexpected ${p}`);
    }),
    getText: vi.fn(async (_p: string) => { if (opts.logError) throw opts.logError; return "a\nb\n"; }),
    deleteJson: vi.fn(async (_p: string) => { if (opts.deleteError) throw opts.deleteError; return {}; }),
    postJson: vi.fn(),
  };
}

function deps(w: ReturnType<typeof cluster>, archived = new Set<string>()): JobPodGcDeps & { saved: unknown[] } {
  const saved: unknown[] = [];
  return {
    saved,
    writer: () => w as never,
    now: () => NOW,
    hasArchive: async (uid) => archived.has(uid),
    saveArchive: async (a) => { saved.push(a); },
    pruneArchive: async () => 0,
  };
}

beforeEach(() => { audits.length = 0; resetJobPodGcState(); });

describe("reapable", () => {
  it("끝나고 1시간이 지난 잡만 고른다", () => {
    const jobs = [job("old"), job("fresh", { finished: ago(JOB_POD_GRACE_MS - 60_000) }), job("running", { finished: null })];
    const pods = [pod("old-1", "uid-old"), pod("fresh-1", "uid-fresh"), pod("running-1", "uid-running", "Running")];
    expect(reapable(jobs, pods, NOW).map((r) => r.job.metadata?.name)).toEqual(["old"]);
  });

  it("파드가 하나라도 끝나지 않았으면(종료 중) 고르지 않는다", () => {
    expect(reapable([job("old")], [pod("a", "uid-old"), pod("b", "uid-old", "Running")], NOW)).toEqual([]);
  });

  it("이미 지워지는 중인 파드는 다시 고르지 않는다", () => {
    const deleting = { ...pod("old-1", "uid-old"), metadata: { ...pod("old-1", "uid-old").metadata, deletionTimestamp: ago(60_000) } };
    expect(reapable([job("old")], [deleting], NOW)).toEqual([]);
  });

  it("이름이 아니라 controller-uid 로 맞춘다 — 같은 이름으로 다시 낸 잡의 파드를 건드리지 않는다", () => {
    expect(reapable([job("old")], [pod("old-1", "uid-other")], NOW)).toEqual([]);
  });

  it("실패한 잡도 Failed 조건 시각 기준으로 고른다", () => {
    expect(reapable([job("bad", { failed: true })], [pod("bad-1", "uid-bad", "Failed")], NOW)).toHaveLength(1);
  });
});

describe("runJobPodGc", () => {
  it("포털 잡은 마지막 파드와 로그를 보관한 뒤 감사를 쓰고 파드를 지운다", async () => {
    const w = cluster([job("j1")], [pod("j1-a", "uid-j1")]);
    const d = deps(w);
    const r = await runJobPodGc(d);
    expect(r).toEqual({ ok: true, reaped: 1, degraded: [] });
    expect(d.saved).toHaveLength(1);
    expect(d.saved[0]).toMatchObject({ jobUid: "uid-j1", namespace: "team-b", jobName: "j1", logs: { main: { lines: ["a", "b"], truncated: false }, "git-clone": { lines: ["a", "b"] } } });
    expect(w.getText.mock.calls[0][0]).toContain("tailLines=5000");
    expect(w.deleteJson).toHaveBeenCalledWith("/api/v1/namespaces/team-b/pods/j1-a");
    expect(audits[0].entry).toMatchObject({ action: "job_pods_reaped", targetType: "job", targetId: "team-b", actorUserId: null, detail: { actorEmail: "system:job-pod-gc", jobs: ["j1"], pods: 1 } });
  });

  it("kubectl 로 낸 잡(포털 라벨 없음)은 보관하지 않고 지운다", async () => {
    const w = cluster([job("ese", { portal: false })], [pod("ese-1", "uid-ese")]);
    const d = deps(w);
    expect((await runJobPodGc(d)).reaped).toBe(1);
    expect(d.saved).toHaveLength(0);
    expect(w.getText).not.toHaveBeenCalled();
  });

  it("이미 보관했으면 로그를 다시 읽지 않는다(지난 주기에 삭제만 실패한 경우)", async () => {
    const w = cluster([job("j1")], [pod("j1-a", "uid-j1")]);
    const d = deps(w, new Set(["uid-j1"]));
    expect((await runJobPodGc(d)).reaped).toBe(1);
    expect(w.getText).not.toHaveBeenCalled();
    expect(d.saved).toHaveLength(0);
  });

  it("로그를 못 읽으면 지우지 않고 다음 주기로 미룬다", async () => {
    const w = cluster([job("j1")], [pod("j1-a", "uid-j1")], { logError: new K8sError(500, "kubelet unreachable") });
    const d = deps(w);
    expect((await runJobPodGc(d)).reaped).toBe(0);
    expect(w.deleteJson).not.toHaveBeenCalled();
    expect(d.saved).toHaveLength(0);
  });

  it("24시간 넘게 로그를 못 읽으면 로그 없이 보관하고 지운다", async () => {
    const w = cluster([job("j1", { finished: ago(LOG_GIVE_UP_MS + 60_000) })], [pod("j1-a", "uid-j1")], { logError: new K8sError(500, "x") });
    const d = deps(w);
    expect((await runJobPodGc(d)).reaped).toBe(1);
    expect((d.saved[0] as { logs: Record<string, unknown> }).logs.main).toBeNull();
  });

  it("시작하지 못한 컨테이너(로그 400)는 null 로 보관하고 진행한다", async () => {
    const w = cluster([job("j1")], [pod("j1-a", "uid-j1")], { logError: new K8sError(400, "not started") });
    const d = deps(w);
    expect((await runJobPodGc(d)).reaped).toBe(1);
    expect(d.saved[0]).toMatchObject({ logs: { main: { lines: [], notStarted: true }, "git-clone": { notStarted: true } } });
  });

  it("삭제 권한이 없으면(403) 그 ns 를 degraded 로 남기고 실패 감사를 쓴다", async () => {
    const w = cluster([job("j1")], [pod("j1-a", "uid-j1")], { deleteError: new K8sError(403, "forbidden") });
    const r = await runJobPodGc(deps(w));
    expect(r).toEqual({ ok: false, reaped: 0, degraded: ["team-b"] });
    expect(audits[0].ok).toBe(false);
  });

  it("삭제 404 는 이미 사라진 것이라 성공으로 센다", async () => {
    const w = cluster([job("j1")], [pod("j1-a", "uid-j1")], { deleteError: new K8sError(404, "gone") });
    expect((await runJobPodGc(deps(w))).ok).toBe(true);
  });

  it("지울 것이 없으면 감사를 쓰지 않는다", async () => {
    const w = cluster([job("j1", { finished: null })], [pod("j1-a", "uid-j1", "Running")]);
    expect((await runJobPodGc(deps(w))).reaped).toBe(0);
    expect(audits).toHaveLength(0);
  });

  it("잡 토큰이 없으면 아무것도 하지 않는다", async () => {
    expect(await runJobPodGc({ ...deps(cluster([], [])), writer: () => null })).toEqual({ ok: true, reaped: 0, degraded: [] });
  });

  it("보관(DB)이 실패한 잡은 남기고 같은 ns 의 다른 잡은 지운다", async () => {
    const w = cluster([job("bad"), job("ese", { portal: false })], [pod("bad-1", "uid-bad"), pod("ese-1", "uid-ese")]);
    const d = deps(w);
    d.saveArchive = async () => { throw new Error("unsupported Unicode escape sequence"); };
    const r = await runJobPodGc(d);
    expect(r).toMatchObject({ ok: true, reaped: 1 });
    expect(w.deleteJson).toHaveBeenCalledTimes(1);
    expect(w.deleteJson).toHaveBeenCalledWith("/api/v1/namespaces/team-b/pods/ese-1");
  });

  it("24시간 넘게 보관하지 못하면 보관 없이 지운다", async () => {
    const w = cluster([job("bad", { finished: ago(LOG_GIVE_UP_MS + 60_000) })], [pod("bad-1", "uid-bad")]);
    const d = deps(w);
    d.hasArchive = async () => { throw new Error("db down"); };
    expect((await runJobPodGc(d)).reaped).toBe(1);
  });

  it("삭제가 403 이면 그 ns 를 한동안 건너뛴다 — 주기마다 감사를 쌓지 않는다", async () => {
    const w = cluster([job("j1")], [pod("j1-a", "uid-j1")], { deleteError: new K8sError(403, "forbidden") });
    await runJobPodGc(deps(w));
    expect(audits).toHaveLength(1);
    const again = await runJobPodGc(deps(w));
    expect(again).toEqual({ ok: true, reaped: 0, degraded: [] });
    expect(audits).toHaveLength(1);
  });

  it("네임스페이스를 못 읽어도 오래된 보관본은 정리한다", async () => {
    const w = cluster([], []);
    w.getJson.mockRejectedValueOnce(new K8sError(500, "x"));
    const d = deps(w);
    const prune = vi.fn(async () => 0);
    d.pruneArchive = prune;
    expect(await runJobPodGc(d)).toEqual({ ok: false, reaped: 0, degraded: ["namespaces"] });
    expect(prune).toHaveBeenCalled();
  });
});
