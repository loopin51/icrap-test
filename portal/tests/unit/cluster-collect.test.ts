import { describe, it, expect } from "vitest";
import { collectCluster } from "@/lib/cluster/collect";
import { K8sError } from "@/lib/k8s/client";

const NODES = { items: [{ metadata: { name: "n1", labels: {} }, status: { allocatable: { cpu: "8", memory: "16Gi" } } }] };
const PODS = { items: [] };
const METRICS = { items: [{ metadata: { name: "n1" }, usage: { cpu: "1", memory: "2Gi" } }] };
const CQS = { items: [] };

function clientFor(map: Record<string, unknown | Error>) {
  return {
    getJson: async <T,>(path: string): Promise<T> => {
      const hit = Object.entries(map).find(([k]) => path.includes(k));
      const val = hit?.[1];
      if (val instanceof Error) throw val;
      return (val ?? {}) as T;
    },
  };
}

describe("collectCluster", () => {
  it("전부 성공하면 degraded 가 비어 있다", async () => {
    const snap = await collectCluster(clientFor({ "/api/v1/nodes": NODES, "/api/v1/pods": PODS, "metrics.k8s.io": METRICS, "kueue.x-k8s.io": CQS }));
    expect(snap.degraded).toEqual([]);
    expect(snap.nodes).toHaveLength(1);
    expect(snap.nodes[0].cpu.used).toBe(1);
    expect(typeof snap.collectedAt).toBe("string");
  });

  it("metrics 만 죽으면 나머지는 살아 있고 degraded 에 표시된다", async () => {
    const snap = await collectCluster(clientFor({ "/api/v1/nodes": NODES, "/api/v1/pods": PODS, "metrics.k8s.io": new K8sError(503, "down"), "kueue.x-k8s.io": CQS }));
    expect(snap.degraded).toEqual(["metrics"]);
    expect(snap.nodes[0].cpu.allocatable).toBe(8);
    expect(snap.nodes[0].cpu.used).toBeNull();
  });

  it("Kueue CRD 가 없으면(404) 쿼터만 비고 degraded 에 남는다", async () => {
    const snap = await collectCluster(clientFor({ "/api/v1/nodes": NODES, "/api/v1/pods": PODS, "metrics.k8s.io": METRICS, "kueue.x-k8s.io": new K8sError(404, "no crd") }));
    expect(snap.queues).toEqual([]);
    expect(snap.degraded).toEqual(["queues"]);
  });

  it("노드를 못 읽으면 그건 치명적이라 예외를 올린다", async () => {
    await expect(collectCluster(clientFor({ "/api/v1/nodes": new K8sError(401, "expired") }))).rejects.toMatchObject({ status: 401 });
  });
});
