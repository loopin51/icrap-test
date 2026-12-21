import type { K8sReader } from "./namespaces";
import type { QueueSlot } from "./types";

/**
 * 대기 중인 잡의 **순번**을 Kueue visibility API 에서 읽는다.
 *
 * 왜 이 API 인가: ClusterQueue 의 `status.pendingWorkloads` 는 "몇 개가 기다리는가" 만 준다.
 * "내가 몇 번째인가" 는 이 aggregated API(`localqueues/pendingworkloads`)에만 있다.
 * 이 배포에는 `kueue-visibility-server` APIService 가 이미 떠 있다(v1beta1·v1beta2, 2026-09-18 실측).
 *
 * ⚠️ 예상 대기 시간은 만들지 않는다. 앞선 잡이 언제 끝나는지 알 수 있는 데이터가 없고
 *    (`activeDeadlineSeconds` 는 상한일 뿐 실제와 무관하다), 근거 없는 숫자를 보여 주면
 *    연구원이 그것을 믿고 계획을 세운다. 순번과 "무엇이 막고 있는가"(Kueue 사유)만 보여준다.
 */
const GROUP = "visibility.kueue.x-k8s.io/v1beta2";

// 큐 이름 규약은 매니페스트와 같다: 팀 ns `team-a` → LocalQueue `team-a-lq`.
export const PENDING_PATH = (ns: string) =>
  `/apis/${GROUP}/namespaces/${ns}/localqueues/${ns}-lq/pendingworkloads`;

interface RawPending {
  items?: Array<{
    metadata?: { ownerReferences?: Array<{ kind?: string; uid?: string }> };
    positionInLocalQueue?: number;
  }>;
}

/**
 * 팀 ns 들의 대기 목록을 읽어 **Job uid → 순번** 으로 만든다.
 * Job 이름이 아니라 uid 로 짝짓는다 — 같은 이름이 다시 쓰일 수 있고, 목록도 uid 를 갖고 있다.
 *
 * 반환값의 `null` 은 "순번을 알 수 없다"(권한 없음·연결 실패)이고, 빈 Map 은 "대기 중인 잡이 없다" 다.
 * 이 둘을 뭉개면 화면이 "대기 없음" 이라고 거짓말한다.
 */
export async function fetchQueuePositions(
  client: K8sReader,
  namespaces: string[],
): Promise<Map<string, QueueSlot> | null> {
  const perNs = await Promise.all(
    namespaces.map((ns) => client.getJson<RawPending>(PENDING_PATH(ns)).catch(() => null)),
  );
  // 전부 실패했으면 판정 불가다. 일부만 실패하면 읽은 팀의 순번은 살린다.
  if (perNs.every((r) => r === null)) return null;

  const out = new Map<string, QueueSlot>();
  for (const res of perNs) {
    const items = res?.items ?? [];
    for (const w of items) {
      const uid = w.metadata?.ownerReferences?.find((o) => o.kind === "Job")?.uid;
      // 순번이 없는 항목은 담지 않는다 — 추측한 값을 순번처럼 보여 주지 않는다.
      if (!uid || typeof w.positionInLocalQueue !== "number") continue;
      out.set(uid, { position: w.positionInLocalQueue, pending: items.length });
    }
  }
  return out;
}
