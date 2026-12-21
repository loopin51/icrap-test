import { evictionReason, findEviction } from "./evictions";
import type { FailureKind, JobStatus, RawCondition, RawEvent, RawJob, RawPod, RawWorkload } from "./types";

export interface StatusInput {
  job: RawJob;
  workload: RawWorkload | null; // null = 아직 Kueue 가 Workload 를 만들지 않았다
  pods: RawPod[];
  workloadsOk: boolean;         // false = Workload 목록을 읽지 못했다(없는 것과 다르다)
  podsOk: boolean;
  /**
   * 팀 ns 의 퇴출(Evicted) 이벤트. 생략·null = 읽지 못했다 → 퇴출을 구분하지 못한 채 예전처럼 판정한다.
   * 빈 배열은 "퇴출 없음" 이라는 사실이다. 둘을 뭉개지 않는다.
   */
  evictions?: RawEvent[] | null;
}

const isTrue = (conds: RawCondition[] | undefined, type: string) => conds?.find((c) => c.type === type && c.status === "True");

// 종료된 파드는 과거의 사실만 말한다. 살아 있는 파드가 현재의 진실이다.
const TERMINAL_PHASES = new Set(["Succeeded", "Failed"]);

/**
 * 판정 대상 파드를 고른다 — 선점 뒤 재생성된 파드가 있으면 그것이 지금의 상태다.
 * ⚠️ k8s creationTimestamp 는 초 단위다. 선점 직후 재생성이 같은 초에 들어오면 시각만으로는 순서를
 *    가릴 수 없고, 목록 API 의 반환 순서에 기대면 끝난 구파드를 골라 "실행 중인 잡이 실패" 로 보인다.
 *    그래서 시각이 같을 때는 **종료되지 않은 파드를 먼저** 둔다.
 */
export function latestPod(pods: RawPod[]): RawPod | null {
  if (pods.length === 0) return null;
  const terminal = (p: RawPod) => (TERMINAL_PHASES.has(p.status?.phase ?? "") ? 1 : 0);
  return [...pods].sort((a, b) => {
    const byTime = (b.metadata?.creationTimestamp ?? "").localeCompare(a.metadata?.creationTimestamp ?? "");
    if (byTime !== 0) return byTime;
    return terminal(a) - terminal(b);
  })[0];
}

/**
 * 잡이 끝났으면 끝난 시각을, 아니면 null 을 준다. 끝남은 Job 조건(Complete·Failed)으로만 판정한다 — 파드가 모두 끝나도
 * 조건이 붙기 전의 짧은 틈에는 아직 끝난 잡이 아니다(파드 정리 루프가 이 틈에 파드를 지우면 판정 근거가 사라진다).
 */
export function jobFinishedAt(job: RawJob): string | null {
  const jc = job.status?.conditions;
  const done = isTrue(jc, "Complete") ?? isTrue(jc, "Failed");
  if (!done) return null;
  return job.status?.completionTime ?? done.lastTransitionTime ?? null;
}

function classifyFailure(cond: RawCondition, pod: RawPod | null): { failure: FailureKind; reason: string | null } {
  if (cond.reason === "DeadlineExceeded") return { failure: "deadline", reason: cond.message ?? "최대 실행 시간 초과" };
  const clone = pod?.status?.initContainerStatuses?.find((s) => s.name === "git-clone")?.state?.terminated;
  if (clone && clone.exitCode !== 0) return { failure: "clone", reason: `git clone 실패 (종료 코드 ${clone.exitCode})` };
  const uv = pod?.status?.initContainerStatuses?.find((s) => s.name === "uv-install")?.state?.terminated;
  if (uv && uv.exitCode !== 0) return { failure: "exit", reason: `uv 준비 실패 (종료 코드 ${uv.exitCode})` };
  const main = pod?.status?.containerStatuses?.find((s) => s.name === "main")?.state?.terminated;
  // OOMKilled 는 종료 코드 137 로도 오지만 reason 이 원인을 정확히 말한다 — 먼저 본다.
  if (main?.reason === "OOMKilled") return { failure: "oom", reason: "메모리 부족(OOMKilled)" };
  if (main) return { failure: "exit", reason: `종료 코드 ${main.exitCode}` };
  return { failure: "exit", reason: cond.message ?? cond.reason ?? null };
}

/**
 * Job·Workload·Pod 에 흩어진 상태를 "왜 아직 안 도는가" 에 답하는 하나로 합친다(spec §5.1).
 * 판정 순서: 종료 → 판정 불가 → Workload(쿼터) → Pod(배치·준비·실행).
 * 끝난 사실은 Job 조건만으로 확정되므로 다른 객체를 못 읽어도 먼저 판정한다. 끝나지 않았는데
 * 판정에 필요한 객체를 못 읽었으면 unknown 이다 — queued 로 뭉개면 "멈췄다" 를 "기다린다" 로 속인다.
 */
export function deriveJobStatus(a: StatusInput): JobStatus {
  const base: JobStatus = {
    phase: "unknown",
    reason: null,
    failure: null,
    gpuClass: a.workload?.status?.admission?.podSetAssignments?.[0]?.flavors?.["nvidia.com/gpu"] ?? null,
    preemptions: a.workload?.status?.requeueState?.count ?? 0,
    startedAt: a.job.status?.startTime ?? null,
    finishedAt: a.job.status?.completionTime ?? null,
  };
  const jc = a.job.status?.conditions;

  if (isTrue(jc, "Complete")) {
    // 퇴출된 파드가 SIGTERM 에 코드 0 으로 끝나면 Job 은 Complete 가 된다. 마지막 파드의 이벤트가 그것을 알려 준다.
    // 마지막 파드만 본다 — 퇴출 뒤 새 파드가 끝까지 돌아 성공했다면 그 잡은 실제로 성공이다.
    const ev = a.podsOk ? findEviction(latestPod(a.pods), a.evictions) : null;
    if (ev) return { ...base, phase: "failed", failure: "evicted", reason: evictionReason(ev) };
    return { ...base, phase: "succeeded" };
  }
  const failed = isTrue(jc, "Failed");
  if (failed) {
    return { ...base, phase: "failed", finishedAt: base.finishedAt ?? failed.lastTransitionTime ?? null, ...classifyFailure(failed, a.podsOk ? latestPod(a.pods) : null) };
  }

  if (!a.workloadsOk) return { ...base, reason: "workloads_unreadable" };
  if (!a.podsOk) return { ...base, reason: "pods_unreadable" };

  const wl = a.workload;
  if (!wl) return { ...base, phase: "queued", reason: "큐에 등록되는 중" };
  const wc = wl.status?.conditions;
  if (!isTrue(wc, "QuotaReserved")) {
    const evicted = wc?.find((c) => c.type === "Evicted");
    if (base.preemptions > 0 || evicted?.reason === "Preempted") {
      return { ...base, phase: "requeued", reason: evicted?.message ?? "선점되어 다시 줄을 섰습니다" };
    }
    return { ...base, phase: "queued", reason: wc?.find((c) => c.type === "QuotaReserved")?.message ?? null };
  }

  const pod = latestPod(a.pods);
  if (!pod) return { ...base, phase: "preparing", reason: "파드 생성 중" };

  const sched = pod.status?.conditions?.find((c) => c.type === "PodScheduled");
  if (sched?.status === "False") return { ...base, phase: "waiting_node", reason: sched.message ?? sched.reason ?? null };

  const clone = pod.status?.initContainerStatuses?.find((s) => s.name === "git-clone");
  if (!clone?.state?.terminated) return { ...base, phase: "preparing", reason: "코드 받는 중" };
  // uv-install 은 2026-10-11 에 더해졌다. 그 전에 만든 잡의 파드에는 없다.
  const uv = pod.status?.initContainerStatuses?.find((s) => s.name === "uv-install");
  if (uv && !uv.state?.terminated) {
    const w = uv.state?.waiting;
    if (w?.reason === "ErrImagePull" || w?.reason === "ImagePullBackOff") {
      return { ...base, phase: "preparing", reason: `이미지를 받지 못함: ${w.message ?? w.reason}` };
    }
    return { ...base, phase: "preparing", reason: "uv 준비 중" };
  }

  const main = pod.status?.containerStatuses?.find((s) => s.name === "main");
  if (main?.state?.running) return { ...base, phase: "running" };
  // 메인이 끝났는데 Job 조건이 아직 안 붙은 짧은 틈이다.
  if (main?.state?.terminated) return { ...base, phase: "running", reason: "마무리 중" };
  const waiting = main?.state?.waiting;
  if (waiting?.reason === "ErrImagePull" || waiting?.reason === "ImagePullBackOff") {
    return { ...base, phase: "preparing", reason: `이미지를 받지 못함: ${waiting.message ?? waiting.reason}` };
  }
  // 3~4GB 이미지를 노드에 처음 받을 때 몇 분 걸린다. 이 상태를 따로 두지 않으면 멈춘 것처럼 보인다.
  return { ...base, phase: "preparing", reason: "이미지 내려받는 중" };
}
