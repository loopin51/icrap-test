// 개인 노드 — 클러스터에는 있지만 포털이 다루지 않는 노드(2026-11-25 사용자 결정, WS1 = worker-private).
// 관리자가 kubectl 로만 쓴다. 이 라벨이 붙은 노드는 /cluster·알림·GPU 클래스 집계에서 아예 없는 것으로 본다.
// 스케줄링은 이 코드가 아니라 노드의 taint(nvidia.com/gpu=private:NoSchedule)가 막는다 — 여기는 "보이지 않게" 만 한다.
export const PRIVATE_NODE_LABEL = "lab.node/private";

interface RawNode { metadata?: { name?: string; labels?: Record<string, string> } }
interface RawPod { spec?: { nodeName?: string } }
type RawList<T> = { items?: T[] } & Record<string, unknown>;

export function isPrivateNode(n: RawNode): boolean {
  return Object.prototype.hasOwnProperty.call(n.metadata?.labels ?? {}, PRIVATE_NODE_LABEL);
}

/** 노드 목록에서 개인 노드를 뺀다. 목록 모양(items 외 필드)은 그대로 둔다. 목록이 아니면 받은 값을 그대로 돌려준다. */
export function withoutPrivateNodes<T>(list: T): T {
  const items = (list as RawList<RawNode> | null)?.items;
  if (!Array.isArray(items)) return list;
  return { ...(list as object), items: items.filter((n) => !isPrivateNode(n)) } as T;
}

/** 개인 노드의 이름 집합. */
export function privateNodeNames(list: unknown): Set<string> {
  const items = (list as RawList<RawNode> | null)?.items ?? [];
  return new Set(items.filter(isPrivateNode).map((n) => n.metadata?.name).filter((x): x is string => !!x));
}

/** 개인 노드에 뜬 파드를 뺀다(아직 스케줄되지 않은 파드는 남긴다). */
export function withoutPodsOn<T>(list: T, nodeNames: Set<string>): T {
  const items = (list as RawList<RawPod> | null)?.items;
  if (!Array.isArray(items) || nodeNames.size === 0) return list;
  return { ...(list as object), items: items.filter((p) => !nodeNames.has(p.spec?.nodeName ?? "")) } as T;
}
