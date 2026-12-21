// 끝난 잡의 파드를 정리한다(Community). 잡 ns(팀·관리자)의 모든 Job 이 대상이다.
//
// 왜 필요한가: 파드의 쓰기 계층과 emptyDir(/workspace, 잡당 최대 200Gi)은 잡이 끝나도 지워지지 않고 **파드가 지워질 때** 지워진다.
// Job TTL 은 7일이라(manifest.ts JOB_TTL_SECONDS — 퇴출 감지의 이벤트 보관과 묶여 있어 줄이지 않는다) 끝난 파드가 7일 동안 노드
// 루트 디스크를 쥔다. 잡의 ephemeral-storage 요청은 실행 중인 파드에만 계산되므로
// 스케줄러도 이것을 막지 못한다.
//
// 그래서 끝나고 JOB_POD_GRACE_MS 가 지난 잡의 파드를 지운다. Job 객체(목록·상태)는 TTL 까지 남는다. 포털이 낸 잡은 지우기 전에
// 마지막 파드의 종료 상태와 로그 꼬리를 platform.job_pod_archive 에 옮긴다(pod-archive.ts) — 화면과 `icrap jobs logs` 가 계속 보인다.
//
// ⚠️ 라이브 클러스터를 공유하는 검증 컨테이너에서는 JOB_POD_GC_ENABLED=0 으로 끈다(시험 중인 코드가 실제 파드를 지우면 안 된다).
import { withAudit } from "@/lib/admin/audit";
import { jobsClusterConfig, makeK8sClient, K8sError } from "@/lib/k8s/client";
import { readPodLog, LOG_MAX_TAIL_LINES } from "./actions";
import { listJobNamespaces } from "./namespaces";
import { hasArchive, pruneArchive, saveArchive, type ArchivedLogs, type PodArchive } from "./pod-archive";
import { jobFinishedAt, latestPod } from "./status";
import type { K8sWriter } from "./submit";
import { LOG_CONTAINERS, type LogContainer, type RawJob, type RawPod } from "./types";

export const JOB_POD_GC_INTERVAL_MS = 10 * 60_000;
/** 끝나고 이만큼 지난 잡의 파드를 지운다(사용자 결정 2026-10-20). 그 사이에는 `kubectl logs` 로도 볼 수 있다. */
export const JOB_POD_GRACE_MS = 60 * 60_000;
/** 로그를 이만큼 오래 못 읽으면(노드가 내려가 있는 등) 로그 없이 보관하고 지운다. 그 전에는 다음 주기에 다시 시도한다. */
export const LOG_GIVE_UP_MS = 24 * 3600_000;
const FIRST_RUN_DELAY_MS = 60_000;
/** 삭제 권한이 없으면(403, Terraform 적용 전) 그 ns 를 이만큼 건너뛴다 — 주기마다 감사 두 행씩 쌓이지 않게. */
export const FORBIDDEN_BACKOFF_MS = 60 * 60_000;
/** 감사 기록의 actorEmail. 사람이 아니라 이 루프가 지웠다는 표시다. */
export const SYSTEM_ACTOR = "system:job-pod-gc";

const TERMINAL = new Set(["Succeeded", "Failed"]);
// Job 컨트롤러가 붙이는 라벨이다. 이름(job-name)이 아니라 uid 로 맞춰 같은 이름으로 다시 낸 잡의 파드를 건드리지 않는다.
const CONTROLLER_UID = "batch.kubernetes.io/controller-uid";
const PORTAL_MANAGED = "lab.job/managed-by";

export interface JobPodGcDeps {
  writer: () => K8sWriter | null;
  now: () => Date;
  hasArchive: (jobUid: string) => Promise<boolean>;
  saveArchive: (a: PodArchive) => Promise<void>;
  pruneArchive: (now: Date) => Promise<number>;
}

const defaultDeps: JobPodGcDeps = {
  writer: () => {
    const cfg = jobsClusterConfig();
    return cfg ? makeK8sClient(cfg) : null;
  },
  now: () => new Date(),
  hasArchive,
  saveArchive,
  pruneArchive,
};

type List<T> = { items?: T[] };

/** 지울 때가 된 잡과 그 파드. 파드가 하나라도 아직 끝나지 않았으면(종료 중·노드 불통) 고르지 않는다. */
export function reapable(jobs: RawJob[], pods: RawPod[], now: Date): Array<{ job: RawJob; pods: RawPod[] }> {
  const out: Array<{ job: RawJob; pods: RawPod[] }> = [];
  for (const job of jobs) {
    const uid = job.metadata?.uid;
    const finished = jobFinishedAt(job);
    if (!uid || !finished) continue;
    if (now.getTime() - Date.parse(finished) < JOB_POD_GRACE_MS) continue;
    // 이미 지워지는 중인 파드(종료자에 걸린 것 포함)는 다시 지우지 않는다 — 주기마다 같은 파드를 감사에 남기게 된다.
    const own = pods.filter((p) => p.metadata?.labels?.[CONTROLLER_UID] === uid && !p.metadata?.deletionTimestamp);
    if (own.length === 0) continue;
    if (!own.every((p) => TERMINAL.has(p.status?.phase ?? ""))) continue;
    out.push({ job, pods: own });
  }
  return out;
}

/**
 * 마지막 파드의 컨테이너 로그를 읽는다. 400 은 그 컨테이너가 시작하지 못했다는 상태라 null 로 둔다.
 * 다른 실패는 던진다 — 호출자가 다음 주기에 다시 시도하거나, 오래됐으면 로그 없이 보관한다.
 */
async function readLogs(w: K8sWriter, ns: string, pod: RawPod): Promise<ArchivedLogs> {
  const names = new Set([...(pod.status?.initContainerStatuses ?? []), ...(pod.status?.containerStatuses ?? [])].map((c) => c.name));
  const logs: ArchivedLogs = {};
  for (const c of LOG_CONTAINERS) {
    if (!names.has(c)) continue;
    try {
      logs[c as LogContainer] = await readPodLog(w, ns, pod.metadata!.name!, c, LOG_MAX_TAIL_LINES);
    } catch (e) {
      if (e instanceof K8sError && e.status === 400) { logs[c as LogContainer] = { lines: [], truncated: false, notStarted: true }; continue; }
      throw e;
    }
  }
  return logs;
}

const givenUp = (job: RawJob, now: Date) => now.getTime() - Date.parse(jobFinishedAt(job)!) >= LOG_GIVE_UP_MS;

/**
 * 포털 잡이면 마지막 파드를 보관한다. true = 지워도 된다, false = 이번 주기에는 남긴다(다음 주기에 다시 시도).
 * 로그를 읽지 못하거나 보관(DB)이 실패해도 LOG_GIVE_UP_MS 가 지나면 지운다 — 한 잡의 영구 실패가 디스크를 다시 채우게 두지 않는다.
 */
async function archiveIfPortal(w: K8sWriter, ns: string, job: RawJob, pods: RawPod[], deps: JobPodGcDeps, now: Date): Promise<boolean> {
  if (job.metadata?.labels?.[PORTAL_MANAGED] !== "portal") return true; // 포털 화면에 나오지 않는 잡은 보관할 곳이 없다.
  const uid = job.metadata!.uid!;
  const label = `${ns}/${job.metadata?.name}`;
  try {
    if (await deps.hasArchive(uid)) return true;
    const pod = latestPod(pods)!;
    let logs: ArchivedLogs;
    try {
      logs = await readLogs(w, ns, pod);
    } catch (e) {
      if (!givenUp(job, now)) {
        console.warn(`[job-pod-gc] ${label} 로그를 읽지 못해 다음 주기에 다시 시도합니다: ${(e as Error).message}`);
        return false;
      }
      console.warn(`[job-pod-gc] ${label} 로그를 ${LOG_GIVE_UP_MS / 3600_000}시간 넘게 읽지 못해 로그 없이 보관합니다`);
      logs = Object.fromEntries(LOG_CONTAINERS.map((c) => [c, null]));
    }
    await deps.saveArchive({ jobUid: uid, namespace: ns, jobName: job.metadata?.name ?? "", pod, logs });
    return true;
  } catch (e) {
    if (!givenUp(job, now)) {
      console.error(`[job-pod-gc] ${label} 보관 실패, 다음 주기에 다시 시도합니다: ${(e as Error).message}`);
      return false;
    }
    console.error(`[job-pod-gc] ${label} ${LOG_GIVE_UP_MS / 3600_000}시간 넘게 보관하지 못해 보관 없이 지웁니다: ${(e as Error).message}`);
    return true;
  }
}

// ns → 이 시각까지 건너뛴다(삭제 403). 프로세스 메모리에만 둔다 — 재시작하면 한 번 더 시도하고 다시 건너뛴다.
const forbiddenUntil = new Map<string, number>();
/** 시험용. */
export function resetJobPodGcState(): void { forbiddenUntil.clear(); }

async function gcNamespace(w: K8sWriter, ns: string, deps: JobPodGcDeps, now: Date): Promise<number> {
  if ((forbiddenUntil.get(ns) ?? 0) > now.getTime()) return 0;
  const [jobs, pods] = await Promise.all([
    w.getJson<List<RawJob>>(`/apis/batch/v1/namespaces/${ns}/jobs`),
    w.getJson<List<RawPod>>(`/api/v1/namespaces/${ns}/pods`),
  ]);
  const ready: Array<{ job: RawJob; pods: RawPod[] }> = [];
  for (const r of reapable(jobs.items ?? [], pods.items ?? [], now)) {
    // 보관이 끝난 잡만 지운다 — 보관이 실패하면 파드를 남겨 다음 주기에 다시 시도한다.
    if (await archiveIfPortal(w, ns, r.job, r.pods, deps, now)) ready.push(r);
  }
  if (ready.length === 0) return 0;

  const podNames = ready.flatMap((r) => r.pods.map((p) => p.metadata?.name ?? "")).filter(Boolean);
  // 감사는 동작보다 먼저, ns 의 한 주기를 한 행으로 쓴다(잡마다 쓰면 하루 수십 행이 된다).
  await withAudit(
    {
      actorUserId: null,
      action: "job_pods_reaped",
      targetType: "job",
      targetId: ns,
      detail: { actorEmail: SYSTEM_ACTOR, jobs: ready.map((r) => r.job.metadata?.name), pods: podNames.length, graceMinutes: JOB_POD_GRACE_MS / 60_000 },
    },
    async () => {
      for (const name of podNames) {
        try {
          await w.deleteJson(`/api/v1/namespaces/${ns}/pods/${name}`);
        } catch (e) {
          if (e instanceof K8sError && e.status === 404) continue; // 그 사이 TTL·사람이 지웠다.
          if (e instanceof K8sError && e.status === 403) {
            forbiddenUntil.set(ns, now.getTime() + FORBIDDEN_BACKOFF_MS);
            console.error(`[job-pod-gc] ${ns} 파드 삭제 권한이 없어 ${FORBIDDEN_BACKOFF_MS / 60_000}분 건너뜁니다(portal-jobs Role 의 pods delete, terraform apply 필요)`);
          }
          throw e;
        }
      }
    },
  );
  return podNames.length;
}

/** 한 번 정리한다. 실패는 던지지 않고 결과로 돌려준다 — 루프가 죽으면 다음 주기도 없다. ns 하나의 실패가 다른 ns 를 막지 않는다. */
export async function runJobPodGc(deps: JobPodGcDeps = defaultDeps): Promise<{ ok: boolean; reaped: number; degraded: string[] }> {
  const w = deps.writer();
  if (!w) return { ok: true, reaped: 0, degraded: [] }; // 잡 기능이 꺼진 배포다.
  const now = deps.now();
  const degraded: string[] = [];
  let reaped = 0;
  try {
    for (const ns of await listJobNamespaces(w)) {
      try {
        reaped += await gcNamespace(w, ns, deps, now);
      } catch (e) {
        degraded.push(ns);
        // 403 이면 Terraform(portal-jobs Role 의 pods delete)이 아직 적용되지 않은 것이다.
        console.error(`[job-pod-gc] ${ns} 정리 실패: ${(e as Error).message}`);
      }
    }
  } catch (e) {
    console.error(`[job-pod-gc] 잡 네임스페이스를 읽지 못함: ${(e as Error).message}`);
    degraded.push("namespaces");
  }
  // 보관본 정리는 클러스터와 무관하다 — 네임스페이스를 못 읽은 주기에도 한다.
  await deps.pruneArchive(now).catch((e) => console.error(`[job-pod-gc] 오래된 보관본 정리 실패: ${(e as Error).message}`));
  if (reaped > 0) console.log(`[job-pod-gc] 끝난 잡의 파드 ${reaped}개를 지웠습니다`);
  return { ok: degraded.length === 0, reaped, degraded };
}

let started = false;

export function startJobPodGc(): void {
  if (started) return;
  started = true;
  if (process.env.JOB_POD_GC_ENABLED === "0") {
    console.log("[job-pod-gc] 끝난 잡 파드 정리 꺼짐(JOB_POD_GC_ENABLED=0)");
    return;
  }
  if (!jobsClusterConfig()) return; // 잡 토큰이 없으면 잡 기능 전체가 꺼져 있다.
  console.log(`[job-pod-gc] 끝난 잡 파드 정리 시작(${JOB_POD_GC_INTERVAL_MS / 60_000}분 주기, 끝나고 ${JOB_POD_GRACE_MS / 60_000}분 뒤)`);
  // 한 번에 하나만 돈다 — 로그 보관이 느릴 때 주기가 겹쳐 같은 잡을 두 번 다루지 않게.
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await runJobPodGc();
    } finally {
      running = false;
    }
  };
  setTimeout(() => {
    void tick();
    setInterval(() => void tick(), JOB_POD_GC_INTERVAL_MS).unref?.();
  }, FIRST_RUN_DELAY_MS).unref?.();
}
