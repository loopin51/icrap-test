import type { AgentReadiness, WaitReason, WorkspaceView } from "@/lib/workspaces";
import { isWaiting } from "@/lib/workspaces";

// 빌드는 running 인데 에이전트가 없는 워크스페이스의 "왜" 를 파드에서 읽는다(워크스페이스는 Deployment 라
// 자리가 없으면 파드가 Pending 으로 기다린다 — coder-templates 의 kubernetes_deployment 주석 참고).
// 순수 판정(waitReasonFromPods)과 조회(attachWaitReasons)를 나눈다. 조회는 실패해도 목록을 막지 않는다.

export interface WaitPod {
  metadata?: { creationTimestamp?: string; deletionTimestamp?: string };
  status?: {
    phase?: string;
    // 스케줄러가 선점을 시작하면 이 파드가 갈 노드를 적어 둔다(낮은 우선순위 파드가 내려가는 동안).
    nominatedNodeName?: string;
    conditions?: Array<{ type?: string; status?: string; reason?: string; message?: string }>;
    containerStatuses?: Array<{ state?: { waiting?: { reason?: string } } }>;
  };
}

export const NO_RESPONSE_TEXT = "응답이 없습니다. 정지했다가 다시 시작해 보세요.";
const TERMINAL = new Set(["Succeeded", "Failed"]);

// agent 는 Coder 가 본 에이전트 상태다. 파드가 Running 인데 에이전트가 끊겼거나(down) 연결 시간이 초과됐으면
// "시작하는 중" 이 아니라 응답 없음 안내를 줘야 한다 — 화면 배지(응답 없음)와 문구가 어긋나고 재시작 안내가 가려진다.
export function waitReasonFromPods(pods: WaitPod[], agent: AgentReadiness | null = null): WaitReason {
  // 쫓겨난(Evicted) 파드는 Succeeded/Failed 로 남고 ReplicaSet 이 새 파드를 띄운다 — 살아 있는 것 중 최신을 본다.
  const live = pods
    .filter((p) => !TERMINAL.has(p.status?.phase ?? "") && !p.metadata?.deletionTimestamp)
    .sort((a, b) => (b.metadata?.creationTimestamp ?? "").localeCompare(a.metadata?.creationTimestamp ?? ""));
  const pod = live[0];
  if (!pod) return { kind: "starting", text: "워크스페이스를 띄우는 중입니다." };

  const sched = pod.status?.conditions?.find((c) => c.type === "PodScheduled");
  if (pod.status?.phase === "Pending" && sched?.status === "False") {
    const msg = sched.message ?? "";
    if (pod.status?.nominatedNodeName) {
      return { kind: "preempting", text: "우선순위가 낮은 작업을 내리고 자리를 만드는 중입니다. 곧 켜집니다." };
    }
    if (/Insufficient nvidia\.com\/gpu/.test(msg)) {
      return { kind: "no_gpu", text: "GPU 가 모두 사용 중이라 자리를 기다리고 있습니다. 자리가 나면 자동으로 켜집니다." };
    }
    if (/Insufficient (cpu|memory)/.test(msg)) {
      return { kind: "no_capacity", text: "CPU·메모리 자리를 기다리고 있습니다. 자리가 나면 자동으로 켜집니다." };
    }
    // 새 워크스페이스의 홈·/data 가 들어갈 디스크가 없다(스케줄러가 Longhorn CSI 용량으로 거른다). 다른 노드는 셀렉터로
    // 빠졌다는 문구가 함께 오므로 no_node 보다 먼저 본다. 디스크는 다른 워크스페이스가 지워지면 비므로 대기다.
    if (/did not have enough free storage/.test(msg)) {
      return { kind: "no_storage", text: "홈·데이터 디스크 자리를 기다리고 있습니다. 자리가 나면 자동으로 켜집니다." };
    }
    if (/node affinity|node selector|didn't match/i.test(msg)) {
      return { kind: "no_node", text: "지금 이 템플릿이 쓸 수 있는 서버가 없습니다. 관리자에게 문의하세요." };
    }
    return { kind: "unknown", text: `자리를 기다리고 있습니다: ${msg.split("\n")[0].slice(0, 160)}` };
  }

  const waiting = pod.status?.containerStatuses?.map((c) => c.state?.waiting?.reason).find(Boolean);
  if (waiting === "ErrImagePull" || waiting === "ImagePullBackOff") {
    return { kind: "image", text: "워크스페이스 이미지를 받지 못하고 있습니다. 관리자에게 문의하세요." };
  }
  if (waiting === "CrashLoopBackOff") {
    return { kind: "crashing", text: "워크스페이스가 계속 다시 시작되고 있습니다. 정지했다가 다시 시작해 보고, 그래도 같으면 관리자에게 문의하세요." };
  }
  if (pod.status?.phase === "Pending") {
    return { kind: "preparing", text: "컨테이너를 준비하는 중입니다(이미지 받기·디스크 연결)." };
  }
  if (agent === "down") {
    return { kind: "no_response", text: NO_RESPONSE_TEXT };
  }
  return { kind: "starting", text: "시작하는 중입니다(에이전트 연결 대기)." };
}

export interface PodReader { getJson<T>(path: string): Promise<T> }

// 파드가 아예 없다 — 파드만 보면 "띄우는 중" 이 끝없이 이어진다. 원인은 ReplicaSet 의 FailedCreate 이벤트에만 있다.
// Deployment·ReplicaSet 은 읽지 않는다(파드 템플릿에 에이전트 토큰이 들어 있다). 이벤트는 workloads ns 에서만 읽는다(portal-reader Role).
export interface WaitEvent {
  reason?: string;
  message?: string;
  involvedObject?: { kind?: string; name?: string };
  lastTimestamp?: string;
  eventTime?: string;
}

const QUOTA_EVENT_WINDOW_MS = 10 * 60_000;
export const QUOTA_EVENTS_PATH = `/api/v1/namespaces/workloads/events?fieldSelector=${encodeURIComponent("reason=FailedCreate")}`;

// 템플릿이 Deployment 이름을 `<접두>-<lower(소유자)>-<lower(워크스페이스)>` 로 만든다(coder-templates/*/main.tf). ReplicaSet 은 그 뒤에 해시를 붙인다.
export function quotaBlocked(events: WaitEvent[], ownerName: string, workspaceName: string, now: Date = new Date()): boolean {
  const key = `${ownerName}-${workspaceName}`.toLowerCase();
  return events.some((e) => {
    if (e.reason !== "FailedCreate" || !/exceeded quota/.test(e.message ?? "")) return false;
    if (!(e.involvedObject?.name ?? "").toLowerCase().includes(key)) return false;
    const at = Date.parse(e.lastTimestamp ?? e.eventTime ?? "");
    return Number.isFinite(at) && now.getTime() - at <= QUOTA_EVENT_WINDOW_MS;
  });
}

const QUOTA_TEXT = "워크스페이스 전체 자원 한도에 닿아 켤 수 없습니다. 쓰지 않는 워크스페이스를 정지하거나 관리자에게 알려 주세요.";

// 기다리는 워크스페이스에만 파드를 읽는다(대부분의 폴링은 k8s 를 치지 않는다). 읽기 토큰이 없거나
// 실패하면 wait 없이 돌려준다 — 화면은 에이전트 상태만으로 "대기 중" 을 보여 준다.
export async function attachWaitReasons(views: WorkspaceView[], reader: PodReader | null): Promise<WorkspaceView[]> {
  if (!reader || !views.some(isWaiting)) return views;
  // 이벤트는 한 번만 읽어 기다리는 워크스페이스끼리 나눠 쓴다.
  let eventsOnce: Promise<WaitEvent[]> | null = null;
  const quotaEvents = () => (eventsOnce ??= reader.getJson<{ items?: WaitEvent[] }>(QUOTA_EVENTS_PATH).then((r) => r.items ?? []));
  return Promise.all(views.map(async (v) => {
    if (!isWaiting(v)) return v;
    try {
      const sel = encodeURIComponent(`coder.owner=${v.ownerName},coder.workspace=${v.name}`);
      const list = await reader.getJson<{ items?: WaitPod[] }>(`/api/v1/namespaces/workloads/pods?labelSelector=${sel}`);
      const pods = list.items ?? [];
      const live = pods.some((p) => !TERMINAL.has(p.status?.phase ?? "") && !p.metadata?.deletionTimestamp);
      // 파드가 없을 때만 이벤트를 본다. 이벤트를 못 읽으면 예전 판정(starting) 그대로다.
      if (!live) {
        const events = await quotaEvents().catch(() => [] as WaitEvent[]);
        if (quotaBlocked(events, v.ownerName, v.name)) return { ...v, wait: { kind: "quota" as const, text: QUOTA_TEXT } };
      }
      return { ...v, wait: waitReasonFromPods(pods, v.agent) };
    } catch {
      return v;
    }
  }));
}
