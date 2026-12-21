import { K8sError } from "@/lib/k8s/client";
import { fetchEvictionEvents } from "./evictions";
import type { K8sReader } from "./namespaces";
import { loadArchivedPods } from "./pod-archive";
import { fetchQueuePositions } from "./queue-position";
import { deriveJobStatus, jobFinishedAt } from "./status";
import type { JobListResult, JobStatus, JobView, QueueSlot, RawJob, RawPod, RawWorkload } from "./types";

type List<T> = { items?: T[] };

// Complete 로 끝난 잡이 하나라도 있을 때만 이벤트를 읽는다 — 퇴출 감지는 "완료로 보이는 잡" 에만 필요하다.
const isComplete = (j: RawJob) => !!j.status?.conditions?.some((c) => c.type === "Complete" && c.status === "True");

/**
 * 끝난 잡의 파드는 정리 루프(pod-gc.ts)가 1시간 뒤 지운다. 그 뒤에는 지우기 전에 옮겨 둔 마지막 파드로 판정한다 —
 * 그래야 실패 사유(종료 코드·OOMKilled)와 퇴출 판정이 7일 동안 그대로 보인다. 보관본을 못 읽으면 파드 없이 판정한다.
 * 파드가 있는 잡은 건드리지 않는다(지금의 파드가 진실이다).
 */
async function withArchivedPods(jobs: RawJob[], podsOf: (job: RawJob) => RawPod[]): Promise<(job: RawJob) => RawPod[]> {
  const missing = jobs.filter((j) => j.metadata?.uid && jobFinishedAt(j) && podsOf(j).length === 0).map((j) => j.metadata!.uid!);
  if (missing.length === 0) return podsOf;
  const archived = await loadArchivedPods(missing);
  if (!archived || archived.size === 0) return podsOf;
  return (job) => {
    const own = podsOf(job);
    if (own.length > 0) return own;
    const pod = job.metadata?.uid ? archived.get(job.metadata.uid) : undefined;
    return pod ? [pod] : own;
  };
}

// 순번은 기다리는 잡에만 의미가 있다. 실행 중·끝난 잡에 붙이면 낡은 값을 보여주게 된다.
const WAITING = new Set(["queued", "requeued"]);

export function toJobView(job: RawJob, status: JobStatus, queuePosition: QueueSlot | null = null): JobView {
  const a = job.metadata?.annotations ?? {};
  const l = job.metadata?.labels ?? {};
  return {
    uid: job.metadata?.uid ?? null,
    namespace: job.metadata?.namespace ?? "",
    name: job.metadata?.name ?? "",
    ownerId: l["lab.owner"] ?? null,
    ownerEmail: a["lab.owner-email"] ?? null,
    repo: a["lab.job/repo"] ?? "",
    ref: a["lab.job/ref"] || null,
    imageId: a["lab.job/image"] ?? "",
    command: a["lab.job/command"] ?? "",
    gpus: Number(a["lab.job/gpus"] ?? "0") || 0,
    vram: a["lab.job/vram"] === "24g" ? "24g" : "any",
    priority: l["kueue.x-k8s.io/priority-class"] === "high" ? "high" : "low",
    createdAt: job.metadata?.creationTimestamp ?? null,
    status,
    queuePosition,
  };
}

async function listNamespace(
  client: K8sReader,
  ns: string,
  ownerId: string | null,
  positions: Map<string, QueueSlot> | null,
): Promise<JobView[]> {
  const selector = ownerId === null ? "lab.job/managed-by=portal" : `lab.job/managed-by=portal,lab.owner=${ownerId}`;
  const jobsPath = `/apis/batch/v1/namespaces/${ns}/jobs?labelSelector=${encodeURIComponent(selector)}`;
  const podsPath = `/api/v1/namespaces/${ns}/pods?labelSelector=${encodeURIComponent(selector)}`;
  const wlPath = `/apis/kueue.x-k8s.io/v1beta2/namespaces/${ns}/workloads`;

  // 잡 목록은 근간이라 실패하면 올린다(호출자가 degraded 로 모은다). Workload·파드는 없어도
  // 잡은 보여야 하므로 실패를 null 로 받아 상태만 unknown 으로 만든다.
  const [jobs, workloads, pods] = await Promise.all([
    client.getJson<List<RawJob>>(jobsPath),
    client.getJson<List<RawWorkload>>(wlPath).catch(() => null),
    client.getJson<List<RawPod>>(podsPath).catch(() => null),
  ]);
  // 퇴출 이벤트는 네임스페이스당 한 번만 읽는다(잡마다 부르지 않는다). 못 읽으면 null → 예전 판정.
  const evictions = (jobs.items ?? []).some(isComplete) ? await fetchEvictionEvents(client, ns) : null;

  const livePods = (job: RawJob) =>
    (pods?.items ?? []).filter((p) => p.metadata?.labels?.["batch.kubernetes.io/job-name"] === job.metadata?.name);
  // 파드 목록을 못 읽었으면(null) 보관본으로 메우지 않는다 — "파드가 없다" 는 사실을 모른다.
  const podsOf = pods ? await withArchivedPods(jobs.items ?? [], livePods) : livePods;

  return (jobs.items ?? []).map((job) => {
    const uid = job.metadata?.uid;
    const workload = workloads?.items?.find((w) => w.metadata?.ownerReferences?.some((o) => o.uid === uid)) ?? null;
    const mine = podsOf(job);
    const status = deriveJobStatus({ job, workload, pods: mine, workloadsOk: workloads !== null, podsOk: pods !== null, evictions });
    // 순번을 못 읽었으면(null) 그대로 null 을 남긴다 — 0 으로 채우면 "맨 앞" 이라는 거짓이 된다.
    const slot = WAITING.has(status.phase) && uid ? positions?.get(uid) ?? null : null;
    return toJobView(job, status, slot);
  });
}

// ownerId = null 이면 관리자 목록(전체). 팀을 옮긴 사람의 예전 잡도 보이도록 모든 팀 ns 를 본다.
export async function listJobs(client: K8sReader, namespaces: string[], ownerId: string | null): Promise<JobListResult> {
  const degraded: string[] = [];
  // 순번은 부가 정보다. 읽지 못하면 null 로 두고 목록은 그대로 보여준다(권한이 없어도 잡은 보여야 한다).
  const positions = await fetchQueuePositions(client, namespaces).catch(() => null);
  const perNs = await Promise.all(
    namespaces.map((ns) => listNamespace(client, ns, ownerId, positions).catch(() => { degraded.push(ns); return [] as JobView[]; })),
  );
  const jobs = perNs.flat().sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""));
  return { jobs, degraded: degraded.sort() };
}

/**
 * 단건 조회. 제출 직후 응답과 409(이미 있음) 응답이 같은 모양을 내기 위해 쓴다.
 * 없으면 예외가 아니라 null 이다 — 호출자가 404·409 를 스스로 고를 수 있어야 한다.
 */
export async function getJobView(client: K8sReader, ns: string, name: string): Promise<JobView | null> {
  let job: RawJob;
  try {
    job = await client.getJson<RawJob>(`/apis/batch/v1/namespaces/${ns}/jobs/${name}`);
  } catch (e) {
    if (e instanceof K8sError && e.status === 404) return null;
    throw e;
  }
  const [workloads, pods, evictions] = await Promise.all([
    client.getJson<List<RawWorkload>>(`/apis/kueue.x-k8s.io/v1beta2/namespaces/${ns}/workloads`).catch(() => null),
    client.getJson<List<RawPod>>(
      `/api/v1/namespaces/${ns}/pods?labelSelector=${encodeURIComponent(`batch.kubernetes.io/job-name=${name}`)}`,
    ).catch(() => null),
    isComplete(job) ? fetchEvictionEvents(client, ns) : Promise.resolve(null),
  ]);
  const workload = workloads?.items?.find((w) => w.metadata?.ownerReferences?.some((o) => o.uid === job.metadata?.uid)) ?? null;
  const live = pods?.items ?? [];
  const podsOf = pods ? await withArchivedPods([job], () => live) : () => live;
  const status = deriveJobStatus({ job, workload, pods: podsOf(job), workloadsOk: workloads !== null, podsOk: pods !== null, evictions });
  return toJobView(job, status, null);
}
