import { parseCpu, parseMemory, parseCount } from "@/lib/k8s/quantity";
import type { ConsumerView } from "./types";
import { ADMIN_JOB_NAMESPACE } from "@/lib/jobs/job-namespace";

interface RawPod {
  metadata?: { name?: string; namespace?: string; uid?: string; labels?: Record<string, string> };
  spec?: { containers?: Array<{ resources?: { requests?: Record<string, string> } }> };
  status?: { phase?: string };
}

const TERMINAL = new Set(["Succeeded", "Failed"]);

// "사용자 작업"을 무엇으로 판정하는가 — 이 목록의 핵심 규칙이라 이름 붙여 여기 모아둔다.
// 실측(2026-09-03): 요청량 0 필터만으로는 longhorn/coder/coder-postgresql/kueue-controller/
// coredns/metrics-server/gpu-operator 등 10개 인프라 파드가 살아남고, 실제 워크스페이스 1개는
// 4번째로 밀려났다 — 전부 requests 를 선언하고 있어서다. 그래서 "요청이 있다"가 아니라
// "라벨로 사용자 작업임을 밝혔다" 또는 "워크로드 네임스페이스에 있다"를 기준으로 삼는다.
const WORKSPACE_LABEL = "coder.workspace";
const QUEUE_LABEL = "kueue.x-k8s.io/queue-name";
// Kueue 가 admit 한 잡의 **파드**에는 queue-name 이 아니라 이 라벨이 붙는다(queue-name 은 Job 에만 있다, 2026-10-17 실측).
// 팀 잡은 아래 네임스페이스 목록으로도 잡히지만, 관리자 큐처럼 새 잡 네임스페이스가 생겨도 빠지지 않게 라벨로도 본다.
const LOCAL_QUEUE_LABEL = "kueue.x-k8s.io/local-queue-name";
const WORKLOAD_NAMESPACES = new Set(["workloads", "team-a", "team-b", ADMIN_JOB_NAMESPACE]);

export function listConsumers(podsRaw: unknown): ConsumerView[] {
  const pods = ((podsRaw as { items?: RawPod[] })?.items ?? []).filter((p) => !TERMINAL.has(p.status?.phase ?? ""));

  const out: ConsumerView[] = [];
  for (const pod of pods) {
    const labels = pod.metadata?.labels ?? {};
    const namespace = pod.metadata?.namespace ?? "";

    // 판정 기준: 라벨(coder.workspace / kueue.x-k8s.io/queue-name) 이거나 워크로드
    // 네임스페이스 소속이면 사용자 작업이다. 인프라 파드는 이 셋 중 어디에도 속하지 않는다
    // (kube-system/coder/gpu-operator 등 전용 네임스페이스에 라벨 없이 산다).
    const isUserWork = Boolean(labels[WORKSPACE_LABEL]) || Boolean(labels[QUEUE_LABEL]) || Boolean(labels[LOCAL_QUEUE_LABEL]) || WORKLOAD_NAMESPACES.has(namespace);
    if (!isUserWork) continue;

    let cpu = 0, memory = 0, gpu = 0;
    for (const c of pod.spec?.containers ?? []) {
      const r = c.resources?.requests ?? {};
      cpu += parseCpu(r.cpu ?? "");
      memory += parseMemory(r.memory ?? "");
      gpu += parseCount(r["nvidia.com/gpu"]);
    }
    // 2차 가드는 그대로 둔다 — 요청이 0 인 파드(예: 초기화 중)까지 보일 이유는 없다.
    if (cpu === 0 && memory === 0 && gpu === 0) continue;

    const workspace = labels[WORKSPACE_LABEL];
    out.push({
      id: pod.metadata?.uid ?? `${namespace}/${pod.metadata?.name ?? ""}`,
      kind: workspace ? "workspace" : "job",
      name: workspace ?? pod.metadata?.name ?? "(이름 없음)",
      namespace,
      // coder.owner 라벨이 없으면(예: Kueue 잡) 소유자를 모른다 — 그래도 목록에서 빼지 않는다.
      owner: labels["coder.owner"] ?? null,
      cpu, memory, gpu,
      status: pod.status?.phase ?? "Unknown",
    });
  }

  // GPU 는 가장 희소한 자원이라 위로 올린다. 같으면 CPU 순.
  return out.sort((a, b) => b.gpu - a.gpu || b.cpu - a.cpu);
}
