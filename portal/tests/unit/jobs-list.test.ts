import { describe, it, expect, vi } from "vitest";
const loadArchivedPods = vi.fn(async (_uids: string[]): Promise<Map<string, unknown> | null> => new Map());
vi.mock("@/lib/jobs/pod-archive", () => ({ loadArchivedPods: (u: string[]) => loadArchivedPods(u) }));

import { listJobs, getJobView } from "@/lib/jobs/list";
import { K8sError } from "@/lib/k8s/client";

const job = (ns: string, name: string, created: string, uid = `${name}-uid`) => ({
  metadata: {
    name, namespace: ns, uid, creationTimestamp: created,
    labels: { "lab.owner": "u1", "kueue.x-k8s.io/priority-class": "low" },
    annotations: { "lab.owner-email": "a@lab.local", "lab.job/repo": "https://x.test/r", "lab.job/ref": "", "lab.job/image": "pytorch-2.14-cu130", "lab.job/command": "python t.py", "lab.job/gpus": "1", "lab.job/vram": "any" },
  },
  status: {},
});

function reader(routes: Record<string, unknown | Error>) {
  const getJson = vi.fn(async (path: string) => {
    const key = Object.keys(routes).find((k) => path.startsWith(k));
    if (!key) throw new Error(`unexpected ${path}`);
    const v = routes[key];
    if (v instanceof Error) throw v;
    return v;
  });
  return { getJson: getJson as never, calls: getJson.mock.calls };
}

describe("listJobs", () => {
  it("소유자 라벨로 거르고, 최신순으로, 입력 annotation 을 되읽는다", async () => {
    const r = reader({
      "/apis/batch/v1/namespaces/team-a/jobs": { items: [job("team-a", "old-aaaaa", "2026-09-15T01:00:00Z"), job("team-a", "new-bbbbb", "2026-09-15T02:00:00Z")] },
      "/apis/kueue.x-k8s.io/v1beta2/namespaces/team-a/workloads": { items: [] },
      "/api/v1/namespaces/team-a/pods": { items: [] },
    });
    const out = await listJobs(r, ["team-a"], "u1");
    expect(out.degraded).toEqual([]);
    expect(out.jobs.map((j) => j.name)).toEqual(["new-bbbbb", "old-aaaaa"]);
    expect(out.jobs[0]).toMatchObject({ uid: "new-bbbbb-uid", namespace: "team-a", ownerId: "u1", ownerEmail: "a@lab.local", ref: null, gpus: 1, vram: "any", priority: "low", status: { phase: "queued" } });
    // 호출 순서에 기대지 않는다 — 순번 조회가 먼저 나갈 수 있다. 잡 목록 호출을 찾아 셀렉터를 본다.
    const jobsCall = r.calls.find((c) => (c[0] as string).startsWith("/apis/batch")) as [string];
    expect(decodeURIComponent(jobsCall[0])).toContain("labelSelector=lab.job/managed-by=portal,lab.owner=u1");
  });

  it("관리자 목록(ownerId=null)은 소유자 셀렉터를 붙이지 않는다", async () => {
    const r = reader({ "/apis/batch": { items: [] }, "/apis/kueue": { items: [] }, "/api/v1": { items: [] } });
    await listJobs(r, ["team-a"], null);
    const jobsCall = decodeURIComponent(r.calls.find((c) => (c[0] as string).startsWith("/apis/batch"))![0] as string);
    expect(jobsCall).toContain("labelSelector=lab.job/managed-by=portal");
    expect(jobsCall).not.toContain("lab.owner");
  });

  it("Workload 는 ownerReferences uid 로, 파드는 job-name 라벨로 잇는다", async () => {
    const r = reader({
      "/apis/batch/v1/namespaces/team-a/jobs": { items: [job("team-a", "j-aaaaa", "2026-09-15T01:00:00Z", "uid-1")] },
      "/apis/kueue.x-k8s.io/v1beta2/namespaces/team-a/workloads": {
        items: [
          { metadata: { ownerReferences: [{ uid: "other" }] }, status: { conditions: [{ type: "QuotaReserved", status: "True" }] } },
          { metadata: { ownerReferences: [{ uid: "uid-1" }] }, status: { conditions: [{ type: "QuotaReserved", status: "False", message: "wait" }] } },
        ],
      },
      "/api/v1/namespaces/team-a/pods": { items: [] },
    });
    expect((await listJobs(r, ["team-a"], "u1")).jobs[0].status).toMatchObject({ phase: "queued", reason: "wait" });
  });

  it("한 팀의 잡 목록을 못 읽어도 다른 팀은 보이고 degraded 에 남긴다", async () => {
    const r = reader({
      "/apis/batch/v1/namespaces/team-a/jobs": new Error("boom"),
      "/apis/batch/v1/namespaces/team-b/jobs": { items: [job("team-b", "j-ccccc", "2026-09-15T01:00:00Z")] },
      "/apis/kueue": { items: [] },
      "/api/v1": { items: [] },
    });
    const out = await listJobs(r, ["team-a", "team-b"], "u1");
    expect(out.degraded).toEqual(["team-a"]);
    expect(out.jobs.map((j) => j.name)).toEqual(["j-ccccc"]);
  });

  it("Workload 를 못 읽으면 잡은 남기고 상태는 unknown", async () => {
    const r = reader({
      "/apis/batch/v1/namespaces/team-a/jobs": { items: [job("team-a", "j-aaaaa", "2026-09-15T01:00:00Z")] },
      "/apis/kueue": new Error("kueue down"),
      "/api/v1": { items: [] },
    });
    const out = await listJobs(r, ["team-a"], "u1");
    expect(out.jobs[0].status.phase).toBe("unknown");
    expect(out.degraded).toEqual([]);
  });
});

describe("listJobs — 대기 순번", () => {
  const pending = (uid: string, pos: number) => ({
    items: [{ metadata: { ownerReferences: [{ kind: "Job", uid }] }, positionInLocalQueue: pos }],
  });

  it("대기 중인 잡에 순번을 붙인다(화면은 +1 해서 보여준다)", async () => {
    const r = reader({
      "/apis/batch/v1/namespaces/team-a/jobs": { items: [job("team-a", "w-aaaaa", "2026-09-15T01:00:00Z", "uid-w")] },
      "/apis/kueue.x-k8s.io/v1beta2/namespaces/team-a/workloads": {
        items: [{ metadata: { ownerReferences: [{ uid: "uid-w" }] }, status: { conditions: [{ type: "QuotaReserved", status: "False", message: "insufficient unused quota for memory" }] } }],
      },
      "/api/v1/namespaces/team-a/pods": { items: [] },
      "/apis/visibility.kueue.x-k8s.io": pending("uid-w", 2),
    });
    const out = await listJobs(r, ["team-a"], "u1");
    expect(out.jobs[0].status.phase).toBe("queued");
    expect(out.jobs[0].queuePosition).toEqual({ position: 2, pending: 1 });
  });

  it("순번을 못 읽으면 null 이고 목록은 그대로 산다 — 권한이 없어도 잡은 보여야 한다", async () => {
    const r = reader({
      "/apis/batch/v1/namespaces/team-a/jobs": { items: [job("team-a", "w-aaaaa", "2026-09-15T01:00:00Z", "uid-w")] },
      "/apis/kueue.x-k8s.io/v1beta2/namespaces/team-a/workloads": { items: [] },
      "/api/v1/namespaces/team-a/pods": { items: [] },
      "/apis/visibility.kueue.x-k8s.io": new Error("403"),
    });
    const out = await listJobs(r, ["team-a"], "u1");
    expect(out.jobs).toHaveLength(1);
    expect(out.jobs[0].queuePosition).toBeNull();
  });

  it("실행 중인 잡에는 순번을 달지 않는다 — 기다리는 것이 아니다", async () => {
    const r = reader({
      "/apis/batch/v1/namespaces/team-a/jobs": { items: [job("team-a", "w-aaaaa", "2026-09-15T01:00:00Z", "uid-w")] },
      "/apis/kueue.x-k8s.io/v1beta2/namespaces/team-a/workloads": {
        items: [{ metadata: { ownerReferences: [{ uid: "uid-w" }] }, status: { conditions: [{ type: "QuotaReserved", status: "True" }, { type: "Admitted", status: "True" }] } }],
      },
      "/api/v1/namespaces/team-a/pods": {
        items: [{
          metadata: { name: "p1", creationTimestamp: "2026-09-15T01:00:10Z", labels: { "batch.kubernetes.io/job-name": "w-aaaaa" } },
          status: { phase: "Running", conditions: [{ type: "PodScheduled", status: "True" }], initContainerStatuses: [{ name: "git-clone", state: { terminated: { exitCode: 0 } } }], containerStatuses: [{ name: "main", state: { running: { startedAt: "x" } } }] },
        }],
      },
      "/apis/visibility.kueue.x-k8s.io": pending("uid-w", 0),
    });
    const out = await listJobs(r, ["team-a"], "u1");
    expect(out.jobs[0].status.phase).toBe("running");
    expect(out.jobs[0].queuePosition).toBeNull();
  });
});

describe("getJobView", () => {
  it("단건을 JobView 로 준다", async () => {
    const client = {
      getJson: vi.fn(async (p: string) => {
        if (p.includes("/jobs/j1")) return job("team-a", "j1", "2026-09-15T01:00:00Z");
        return { items: [] };
      }),
    };
    const view = await getJobView(client as never, "team-a", "j1");
    expect(view).toMatchObject({ namespace: "team-a", name: "j1" });
  });

  it("없으면 null 이다 — 404 를 예외로 올리지 않는다", async () => {
    const client = { getJson: vi.fn(async () => { throw new K8sError(404, "not found"); }) };
    expect(await getJobView(client as never, "team-a", "gone")).toBeNull();
  });
});

describe("정리된 파드의 보관본으로 판정한다(pod-gc)", () => {
  const failedJob = (name: string) => ({
    ...job("team-a", name, "2026-10-20T01:00:00Z"),
    status: { conditions: [{ type: "Failed", status: "True", reason: "BackoffLimitExceeded", lastTransitionTime: "2026-10-20T02:00:00Z" }] },
  });
  const archivedPod = { metadata: { name: "f-1", uid: "p1" }, status: { phase: "Failed", containerStatuses: [{ name: "main", state: { terminated: { exitCode: 0, reason: "OOMKilled" } } }] } };

  it("파드가 없는 끝난 잡은 보관된 파드로 실패 사유를 낸다", async () => {
    loadArchivedPods.mockResolvedValueOnce(new Map([["fail-aaaaa-uid", archivedPod]]));
    const r = reader({
      "/apis/batch/v1/namespaces/team-a/jobs": { items: [failedJob("fail-aaaaa")] },
      "/apis/kueue.x-k8s.io/v1beta2/namespaces/team-a/workloads": { items: [] },
      "/api/v1/namespaces/team-a/pods": { items: [] },
    });
    const out = await listJobs(r, ["team-a"], "u1");
    expect(out.jobs[0].status).toMatchObject({ phase: "failed", failure: "oom" });
    expect(loadArchivedPods).toHaveBeenLastCalledWith(["fail-aaaaa-uid"]);
  });

  it("파드 목록을 못 읽었으면 보관본을 찾지 않는다", async () => {
    loadArchivedPods.mockClear();
    const r = reader({
      "/apis/batch/v1/namespaces/team-a/jobs": { items: [failedJob("fail-aaaaa")] },
      "/apis/kueue.x-k8s.io/v1beta2/namespaces/team-a/workloads": { items: [] },
      "/api/v1/namespaces/team-a/pods": new K8sError(500, "x"),
    });
    await listJobs(r, ["team-a"], "u1");
    expect(loadArchivedPods).not.toHaveBeenCalled();
  });

  it("단건 조회도 보관본을 쓴다", async () => {
    loadArchivedPods.mockResolvedValueOnce(new Map([["fail-aaaaa-uid", archivedPod]]));
    const r = reader({
      "/apis/batch/v1/namespaces/team-a/jobs/fail-aaaaa": failedJob("fail-aaaaa"),
      "/apis/kueue.x-k8s.io/v1beta2/namespaces/team-a/workloads": { items: [] },
      "/api/v1/namespaces/team-a/pods": { items: [] },
    });
    expect((await getJobView(r, "team-a", "fail-aaaaa"))?.status).toMatchObject({ phase: "failed", failure: "oom" });
  });
});
