import { aggregateNodes } from "./nodes";
import { listConsumers } from "./consumers";
import { toQueueViews } from "./queues";
import type { ClusterSnapshot } from "./types";
import { privateNodeNames, withoutPodsOn, withoutPrivateNodes } from "@/lib/k8s/private-nodes";

// ?resourceVersion=0 은 apiserver 에게 "watch 캐시에서 줘도 된다"고 알려 쿼럼 etcd 읽기를
// 피한다(실측: pods LIST 가 31개 파드에서 470KB, 이 화면은 5초마다 폴링한다). metrics.k8s.io
// 는 etcd 가 아니라 실시간 집계라 캐시 개념이 없어 붙이지 않는다.
const NODES = "/api/v1/nodes?resourceVersion=0";
const PODS = "/api/v1/pods?resourceVersion=0";
const METRICS = "/apis/metrics.k8s.io/v1beta1/nodes";
// Kueue 0.18.2: v1beta1 은 지원 종료(apiserver 가 deprecation 경고를 반환), v1beta2 가
// 저장/선호 버전이다. spec.cohort 가 spec.cohortName 으로 이름이 바뀐 것 외 이 코드가 읽는
// 필드는 두 버전에서 동일하다(실측, queues.ts 참고).
// lib/admin/teams.ts 가 같은 경로로 팀 쿼터를 읽는다.
export const QUEUES = "/apis/kueue.x-k8s.io/v1beta2/clusterqueues?resourceVersion=0";

interface Reader { getJson<T>(path: string): Promise<T> }

// 부분 실패가 전체 실패가 되면 안 된다. metrics-server 나 Kueue 는 없어도 나머지는 보여야
// 하므로 실패를 degraded 로 모은다. 반대로 nodes/pods 는 이 화면의 근간이라 실패하면
// 예외를 올려 라우트가 원인(401 등)을 판별하게 한다.
async function optional<T>(p: Promise<T>, label: string, degraded: string[]): Promise<T | null> {
  try { return await p; } catch { degraded.push(label); return null; }
}

export async function collectCluster(client: Reader): Promise<ClusterSnapshot> {
  const degraded: string[] = [];

  const [allNodes, allPods] = await Promise.all([client.getJson<unknown>(NODES), client.getJson<unknown>(PODS)]);
  // 개인 노드는 이 화면에 없는 노드다 — 그 노드와 거기 뜬 파드를 둘 다 뺀다(lib/k8s/private-nodes.ts).
  const nodes = withoutPrivateNodes(allNodes);
  const pods = withoutPodsOn(allPods, privateNodeNames(allNodes));
  const [metrics, queues] = await Promise.all([
    optional(client.getJson<unknown>(METRICS), "metrics", degraded),
    optional(client.getJson<unknown>(QUEUES), "queues", degraded),
  ]);

  return {
    nodes: aggregateNodes(nodes, pods, metrics),
    consumers: listConsumers(pods),
    queues: toQueueViews(queues),
    collectedAt: new Date().toISOString(),
    degraded,
    // 수집기는 자격증명을 모른다 — 만료 임박 여부는 라우트가 채운다(app/api/cluster/route.ts).
    tokenDaysRemaining: null,
  };
}
