import { K8sError } from "@/lib/k8s/client";
import { recordAudit, withAudit } from "@/lib/admin/audit";
import { loadArchivedLog } from "./pod-archive";
import { jobFinishedAt, latestPod } from "./status";
import type { K8sWriter } from "./submit";
import type { LogContainer, RawJob, RawPod } from "./types";

export interface Actor { userId: string; email: string; isAdmin: boolean }

// 남의 잡과 없는 잡을 구분하지 않는다 — 403 과 404 가 갈리면 "그 이름의 잡이 있다" 를 알려 주는 신탁이 된다.
// 그래서 상태는 항상 404 이고, 생성자도 상태를 받지 않는다.
export class JobAccessError extends Error {
  readonly status = 404 as const;
  constructor(message: string) {
    super(message);
    this.name = "JobAccessError";
  }
}

async function readJob(w: K8sWriter, ns: string, name: string): Promise<RawJob | null> {
  try {
    return await w.getJson<RawJob>(`/apis/batch/v1/namespaces/${ns}/jobs/${name}`);
  } catch (e) {
    if (e instanceof K8sError && e.status === 404) return null;
    throw e;
  }
}

// RBAC 는 "포털이 팀 ns 에 쓸 수 있다" 까지만 보장한다. 이 사람이 이 잡을 만질 수 있는지는 여기서 본다.
function canTouch(job: RawJob, actor: Actor): boolean {
  return actor.isAdmin || job.metadata?.labels?.["lab.owner"] === actor.userId;
}

export async function cancelJob(
  w: K8sWriter, ns: string, name: string, actor: Actor,
  // API 경로가 via/tokenId 를 남긴다. 화면은 넘기지 않으므로 기존 기록 모양이 그대로다.
  auditExtra: Record<string, unknown> = {},
): Promise<"deleted" | "already_gone"> {
  const target = { actorUserId: actor.userId, action: "job_cancel", targetType: "job" as const, targetId: `${ns}/${name}` };
  const job = await readJob(w, ns, name);
  if (!job) {
    // 폴링 사이에 끝나 TTL 로 지워지는 일이 흔하다. 사용자에게는 성공이고, 기록에는 사실대로 남긴다.
    await recordAudit({ ...target, detail: { ...auditExtra, actorEmail: actor.email, result: "already_gone" } }).catch(() => {});
    return "already_gone";
  }
  if (!canTouch(job, actor)) {
    // 남의 잡: 없는 잡과 같은 응답을 준다(존재 여부 노출 방지). 시도는 기록에 사실대로 남긴다.
    await recordAudit({ ...target, detail: { ...auditExtra, actorEmail: actor.email, result: "not_owner" } }).catch(() => {});
    return "already_gone";
  }
  await withAudit(
    { ...target, detail: { ...auditExtra, actorEmail: actor.email, owner: job.metadata?.labels?.["lab.owner"] ?? null, byAdmin: actor.isAdmin } },
    async () => {
      try {
        // Background: 파드도 함께 정리된다. Workload 는 ownerReference 로 Kueue 가 지운다.
        await w.deleteJson(`/apis/batch/v1/namespaces/${ns}/jobs/${name}?propagationPolicy=Background`);
      } catch (e) {
        if (e instanceof K8sError && e.status === 404) return;
        throw e;
      }
    },
  );
  return "deleted";
}

// 로그는 마지막 줄을 볼 수 있어야 한다. kubelet 은 tailLines 로 구간을 먼저 정한 뒤 limitBytes 를 그 구간의
// **앞에서부터** 자른다 — 구간이 한도를 넘으면 잘리는 쪽이 가장 최근 줄이다(트레이스백·마지막 스텝).
// 그래서 한도에 닿으면 줄 수를 줄여 다시 읽는다. 줄이 줄수록 구간이 최신 쪽으로 좁혀지므로 끝이 살아남는다.
export const LOG_TAIL_LINES = 500;
// /api/v1 은 호출자가 줄 수를 고른다(학습 로그 전체를 검토하는 자동화). 바이트 한도는 그대로라 응답 크기는 늘지 않는다.
export const LOG_MAX_TAIL_LINES = 5000;
const LOG_LIMIT_BYTES = 1048576;
const LOG_MIN_TAIL = 5;

/** 파드 하나의 컨테이너 로그 꼬리를 읽는다. 한도에 닿으면 줄 수를 줄여 다시 읽는다(위 주석). 정리 루프의 보관도 이것을 쓴다. */
export async function readPodLog(
  w: K8sWriter, ns: string, podName: string, container: LogContainer, tailLines: number = LOG_TAIL_LINES,
): Promise<{ lines: string[]; truncated: boolean }> {
  const base = `/api/v1/namespaces/${ns}/pods/${podName}/log?container=${container}`;
  const wanted = Math.min(Math.max(1, Math.floor(tailLines)), LOG_MAX_TAIL_LINES);
  let tail = wanted;
  let text = "";
  let truncated = false;
  for (;;) {
    text = await w.getText(`${base}&tailLines=${tail}&limitBytes=${LOG_LIMIT_BYTES}`);
    // 한도에 닿았다면 응답이 잘렸을 수 있다(정확히 한도와 같은 길이는 사실상 잘림이다).
    if (Buffer.byteLength(text) < LOG_LIMIT_BYTES) break;
    truncated = true;
    if (tail <= Math.min(LOG_MIN_TAIL, wanted)) break;
    tail = Math.max(LOG_MIN_TAIL, Math.floor(tail / 4));
  }
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  // 최소 줄 수로도 한도에 닿으면(한 줄이 1MiB 를 넘는 경우) 줄이 중간에서 잘려 있다 — 그대로 알린다.
  // 줄 수를 줄여 읽었다면 요청한 줄 수보다 적게 보이는 것이므로 그것도 잘림이다.
  return { lines, truncated: truncated || tail < wanted };
}

export async function readJobLogs(
  w: K8sWriter, ns: string, name: string, container: LogContainer, actor: Actor,
  tailLines: number = LOG_TAIL_LINES,
): Promise<{ lines: string[] | null; reason: string | null; truncated: boolean }> {
  const job = await readJob(w, ns, name);
  // 없는 잡과 남의 잡은 같은 404 다.
  if (!job || !canTouch(job, actor)) throw new JobAccessError("잡이 없습니다");

  const selector = encodeURIComponent(`batch.kubernetes.io/job-name=${name}`);
  const pods = await w.getJson<{ items?: RawPod[] }>(`/api/v1/namespaces/${ns}/pods?labelSelector=${selector}`);
  // 선점 뒤 재생성된 파드가 있으면 그것이 지금의 로그다.
  const pod = latestPod(pods.items ?? []);
  if (!pod?.metadata?.name) {
    // 끝난 잡의 파드는 정리 루프(pod-gc.ts)가 1시간 뒤 지운다. 지우기 전에 옮겨 둔 꼬리를 보여 준다.
    const uid = job.metadata?.uid;
    if (uid && jobFinishedAt(job)) {
      // 보관본을 못 읽으면(DB 오류, 0019 적용 전) 500 대신 no_pod 로 내려간다 — 목록(loadArchivedPods)과 같은 태도다.
      const archived = await loadArchivedLog(uid, container).catch((e) => {
        console.warn(`[jobs] ${ns}/${name} 보관된 로그를 읽지 못했습니다: ${(e as Error).message}`);
        return null;
      });
      if (archived?.found) {
        if (!archived.present || archived.log?.notStarted) return { lines: null, reason: "container_not_started", truncated: false };
        if (!archived.log) return { lines: null, reason: "log_unavailable", truncated: false };
        const want = Math.min(Math.max(1, Math.floor(tailLines)), LOG_MAX_TAIL_LINES);
        const lines = archived.log.lines.slice(-want);
        return { lines, reason: null, truncated: archived.log.truncated && want > lines.length };
      }
    }
    return { lines: null, reason: "no_pod", truncated: false };
  }

  try {
    const r = await readPodLog(w, ns, pod.metadata.name, container, tailLines);
    return { lines: r.lines, reason: null, truncated: r.truncated };
  } catch (e) {
    // 컨테이너가 아직 시작 전이면 kubelet 이 400 을 준다. 오류가 아니라 상태다.
    if (e instanceof K8sError && e.status === 400) return { lines: null, reason: "container_not_started", truncated: false };
    throw e;
  }
}
