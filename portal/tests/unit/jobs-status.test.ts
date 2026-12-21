import { describe, it, expect } from "vitest";
import { deriveJobStatus, latestPod, type StatusInput } from "@/lib/jobs/status";
import type { RawCondition, RawJob, RawPod, RawWorkload } from "@/lib/jobs/types";

const job = (conditions: RawCondition[] = [], extra: { startTime?: string; completionTime?: string } = {}): RawJob => ({
  metadata: { name: "resnet-a1b2c", namespace: "team-a", uid: "job-uid" },
  status: { conditions, ...extra },
});
const wl = (conditions: RawCondition[], extra: Omit<NonNullable<RawWorkload["status"]>, "conditions"> = {}): RawWorkload => ({
  metadata: { ownerReferences: [{ uid: "job-uid" }] },
  status: { conditions, ...extra },
});
const T = (type: string, reason?: string, message?: string) => ({ type, status: "True", reason, message });
const F = (type: string, reason?: string, message?: string) => ({ type, status: "False", reason, message });
const admitted = (flavor = "rtx5080-16g") =>
  wl([T("QuotaReserved"), T("Admitted")], { admission: { podSetAssignments: [{ flavors: { cpu: "cpu-default", "nvidia.com/gpu": flavor } }] } });
const pod = (status: NonNullable<RawPod["status"]>, created = "2026-09-15T01:00:00Z"): RawPod => ({ metadata: { name: `p-${created}`, creationTimestamp: created }, status });
const run = (a: Partial<StatusInput>) => deriveJobStatus({ job: job(), workload: null, pods: [], workloadsOk: true, podsOk: true, ...a });

describe("deriveJobStatus", () => {
  it("Workload 가 아직 없으면 queued", () => {
    expect(run({}).phase).toBe("queued");
  });

  it("쿼터 예약 전이면 queued 이고 Kueue 메시지를 사유로 준다", () => {
    const s = run({ workload: wl([F("QuotaReserved", "Pending", "couldn't assign flavors to pod set main: insufficient unused quota for cpu")]) });
    expect(s).toMatchObject({ phase: "queued", reason: "couldn't assign flavors to pod set main: insufficient unused quota for cpu", preemptions: 0 });
  });

  it("선점된 뒤 다시 줄 서면 requeued 와 선점 횟수", () => {
    const s = run({ workload: wl([F("QuotaReserved", "Pending"), T("Evicted", "Preempted", "Preempted to accommodate a workload")], { requeueState: { count: 2 } }) });
    expect(s).toMatchObject({ phase: "requeued", preemptions: 2 });
  });

  it("Evicted 사유가 Preempted 면 requeueState 가 없어도 requeued", () => {
    expect(run({ workload: wl([F("QuotaReserved"), T("Evicted", "Preempted")]) }).phase).toBe("requeued");
  });

  it("admit 됐는데 파드가 아직 없으면 preparing", () => {
    expect(run({ workload: admitted() })).toMatchObject({ phase: "preparing", gpuClass: "rtx5080-16g" });
  });

  it("스케줄 불가면 waiting_node 와 스케줄러 메시지", () => {
    const p = pod({ phase: "Pending", conditions: [F("PodScheduled", "Unschedulable", "0/2 nodes are available: 1 node(s) were unschedulable")] });
    expect(run({ workload: admitted(), pods: [p] })).toMatchObject({ phase: "waiting_node", reason: "0/2 nodes are available: 1 node(s) were unschedulable" });
  });

  it("git-clone 뒤 uv-install 이 끝나기 전이면 preparing(uv 준비 중), 이미지를 못 받으면 그 사유", () => {
    const cloned = { name: "git-clone", state: { terminated: { exitCode: 0 } } };
    const copying = pod({ phase: "Pending", conditions: [T("PodScheduled")], initContainerStatuses: [cloned, { name: "uv-install", state: { running: { startedAt: "x" } } }] });
    expect(run({ workload: admitted(), pods: [copying] })).toMatchObject({ phase: "preparing", reason: "uv 준비 중" });
    const pull = pod({ phase: "Pending", conditions: [T("PodScheduled")], initContainerStatuses: [cloned, { name: "uv-install", state: { waiting: { reason: "ImagePullBackOff", message: "not found" } } }] });
    expect(run({ workload: admitted(), pods: [pull] })).toMatchObject({ phase: "preparing", reason: "이미지를 받지 못함: not found" });
  });

  it("uv-install 이 실패하면 failed/exit 와 uv 준비 실패 사유", () => {
    const p = pod({ phase: "Failed", initContainerStatuses: [{ name: "git-clone", state: { terminated: { exitCode: 0 } } }, { name: "uv-install", state: { terminated: { exitCode: 1 } } }] });
    expect(run({ job: job([T("Failed", "BackoffLimitExceeded")]), pods: [p] })).toMatchObject({ failure: "exit", reason: "uv 준비 실패 (종료 코드 1)" });
  });

  it("git-clone 이 끝나기 전이면 preparing(코드 받는 중)", () => {
    const p = pod({ phase: "Pending", conditions: [T("PodScheduled")], initContainerStatuses: [{ name: "git-clone", state: { running: { startedAt: "x" } } }] });
    expect(run({ workload: admitted(), pods: [p] })).toMatchObject({ phase: "preparing", reason: "코드 받는 중" });
  });

  it("메인 컨테이너가 ContainerCreating 이면 preparing(이미지 내려받는 중)", () => {
    const p = pod({
      phase: "Pending", conditions: [T("PodScheduled")],
      initContainerStatuses: [{ name: "git-clone", state: { terminated: { exitCode: 0 } } }],
      containerStatuses: [{ name: "main", state: { waiting: { reason: "PodInitializing" } } }],
    });
    expect(run({ workload: admitted(), pods: [p] })).toMatchObject({ phase: "preparing", reason: "이미지 내려받는 중" });
  });

  it("이미지 pull 실패는 preparing 으로 두되 사유를 드러낸다", () => {
    const p = pod({
      phase: "Pending", conditions: [T("PodScheduled")],
      initContainerStatuses: [{ name: "git-clone", state: { terminated: { exitCode: 0 } } }],
      containerStatuses: [{ name: "main", state: { waiting: { reason: "ImagePullBackOff", message: "manifest unknown" } } }],
    });
    expect(run({ workload: admitted(), pods: [p] }).reason).toBe("이미지를 받지 못함: manifest unknown");
  });

  it("메인 컨테이너가 돌면 running", () => {
    const p = pod({
      phase: "Running", conditions: [T("PodScheduled")],
      initContainerStatuses: [{ name: "git-clone", state: { terminated: { exitCode: 0 } } }],
      containerStatuses: [{ name: "main", state: { running: { startedAt: "2026-09-15T01:02:00Z" } } }],
    });
    expect(run({ job: job([], { startTime: "2026-09-15T01:00:30Z" }), workload: admitted(), pods: [p] })).toMatchObject({ phase: "running", startedAt: "2026-09-15T01:00:30Z", gpuClass: "rtx5080-16g" });
  });

  it("Job Complete 면 succeeded — Workload 를 못 읽었어도 끝난 사실은 확정이다", () => {
    const s = run({ job: job([T("Complete")], { completionTime: "2026-09-15T02:00:00Z" }), workloadsOk: false, podsOk: false });
    expect(s).toMatchObject({ phase: "succeeded", finishedAt: "2026-09-15T02:00:00Z" });
  });

  it("DeadlineExceeded 는 deadline", () => {
    expect(run({ job: job([T("Failed", "DeadlineExceeded", "Job was active longer than specified deadline")]) })).toMatchObject({ phase: "failed", failure: "deadline" });
  });

  it("git-clone 비정상 종료는 clone", () => {
    const p = pod({ phase: "Failed", initContainerStatuses: [{ name: "git-clone", state: { terminated: { exitCode: 128 } } }] });
    expect(run({ job: job([T("Failed", "BackoffLimitExceeded")]), pods: [p] })).toMatchObject({ failure: "clone", reason: "git clone 실패 (종료 코드 128)" });
  });

  it("OOMKilled 는 종료 코드보다 먼저 판정한다", () => {
    const p = pod({
      phase: "Failed",
      initContainerStatuses: [{ name: "git-clone", state: { terminated: { exitCode: 0 } } }],
      containerStatuses: [{ name: "main", state: { terminated: { exitCode: 137, reason: "OOMKilled" } } }],
    });
    expect(run({ job: job([T("Failed", "BackoffLimitExceeded")]), pods: [p] })).toMatchObject({ failure: "oom" });
  });

  it("그 밖의 실패는 exit 와 종료 코드", () => {
    const p = pod({
      phase: "Failed",
      initContainerStatuses: [{ name: "git-clone", state: { terminated: { exitCode: 0 } } }],
      containerStatuses: [{ name: "main", state: { terminated: { exitCode: 1, reason: "Error" } } }],
    });
    expect(run({ job: job([T("Failed", "BackoffLimitExceeded")]), pods: [p] })).toMatchObject({ failure: "exit", reason: "종료 코드 1" });
  });

  it("실패했는데 파드를 못 읽으면 조건 메시지로 사유를 준다", () => {
    expect(run({ job: job([T("Failed", "BackoffLimitExceeded", "Job has reached the specified backoff limit")]), podsOk: false }))
      .toMatchObject({ phase: "failed", failure: "exit", reason: "Job has reached the specified backoff limit" });
  });

  it("끝나지 않은 잡에서 Workload 를 못 읽으면 unknown — queued 로 뭉개지 않는다", () => {
    expect(run({ workloadsOk: false })).toMatchObject({ phase: "unknown", reason: "workloads_unreadable" });
  });

  it("끝나지 않은 잡에서 파드를 못 읽으면 unknown", () => {
    expect(run({ workload: admitted(), podsOk: false })).toMatchObject({ phase: "unknown", reason: "pods_unreadable" });
  });
});

describe("latestPod", () => {
  it("가장 최근에 만든 파드를 고른다 — 선점 뒤 재생성된 파드가 판정 대상이다", () => {
    const old = pod({ phase: "Failed" }, "2026-09-15T01:00:00Z");
    const neu = pod({ phase: "Pending" }, "2026-09-15T03:00:00Z");
    expect(latestPod([old, neu])).toBe(neu);
    expect(latestPod([])).toBeNull();
  });

  it("시각이 같으면 종료되지 않은 파드를 고른다 — 선점 직후 재생성이 같은 초에 들어올 수 있다", () => {
    const dead = pod({ phase: "Failed", containerStatuses: [{ name: "main", state: { terminated: { exitCode: 1 } } }] }, "2026-09-15T01:00:00Z");
    const alive = pod({ phase: "Running", conditions: [T("PodScheduled")], initContainerStatuses: [{ name: "git-clone", state: { terminated: { exitCode: 0 } } }], containerStatuses: [{ name: "main", state: { running: { startedAt: "2026-09-15T01:00:00Z" } } }] }, "2026-09-15T01:00:00Z");
    // 목록 순서에 기대지 않는다: 두 순서 모두에서 살아 있는 파드를 골라야 한다.
    expect(latestPod([dead, alive])).toBe(alive);
    expect(latestPod([alive, dead])).toBe(alive);
  });

  it("같은 초에 재생성된 파드가 있으면 상태 판정도 실행 중으로 나온다", () => {
    const dead = pod({ phase: "Failed", containerStatuses: [{ name: "main", state: { terminated: { exitCode: 1 } } }] }, "2026-09-15T01:00:00Z");
    const alive = pod({ phase: "Running", conditions: [T("PodScheduled")], initContainerStatuses: [{ name: "git-clone", state: { terminated: { exitCode: 0 } } }], containerStatuses: [{ name: "main", state: { running: { startedAt: "2026-09-15T01:00:00Z" } } }] }, "2026-09-15T01:00:00Z");
    expect(run({ workload: admitted(), pods: [dead, alive] }).phase).toBe("running");
  });
});

// 아래 픽스처는 2026-09-18 에 **라이브 클러스터**(단일 노드, Kueue 0.18.2 v1beta2)에서 그대로 받은
// 객체다. 손으로 쓴 픽스처는 조건 이름·사유 문구가 실제와 어긋나도 통과하므로, 실측 객체로 고정한다.
// 수집 방법: 잡을 각 상태까지 돌린 뒤 `kubectl get job/workloads/pods -o json`.
