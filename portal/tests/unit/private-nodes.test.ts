import { describe, it, expect } from "vitest";
import { isPrivateNode, privateNodeNames, withoutPodsOn, withoutPrivateNodes } from "@/lib/k8s/private-nodes";
import { collectCluster } from "@/lib/cluster/collect";
import { summarizeGpuClasses } from "@/lib/jobs/gpu-classes";

const PUBLIC = {
  metadata: { name: "worker-gpu-a", labels: { "lab.gpu/class": "a5000-24g" } },
  status: {
    allocatable: { cpu: "38", memory: "120Gi", "nvidia.com/gpu": "1" },
    capacity: { memory: "120Gi" },
    conditions: [{ type: "Ready", status: "True" }],
  },
};
// 클래스 라벨이 붙어 있어도 개인 노드면 빠져야 한다(라벨을 실수로 붙인 경우까지 막는다).
const PRIVATE = {
  metadata: { name: "worker-private", labels: { "lab.node/private": "lab-user", "lab.gpu/class": "a5000-24g" } },
  status: {
    allocatable: { cpu: "62", memory: "246Gi", "nvidia.com/gpu": "1" },
    capacity: { memory: "246Gi" },
    conditions: [{ type: "Ready", status: "False" }],
  },
};
const NODES = { kind: "NodeList", items: [PUBLIC, PRIVATE] };
const POD = (name: string, node?: string) => ({
  metadata: { name, namespace: "workloads", labels: { "coder.workspace": name, "coder.owner": "a" } },
  spec: { nodeName: node, containers: [{ resources: { requests: { cpu: "1", memory: "1Gi" } } }] },
  status: { phase: node ? "Running" : "Pending" },
});
const PODS = { items: [POD("pub", "worker-gpu-a"), POD("priv", "worker-private"), POD("pending")] };

describe("private-nodes 헬퍼", () => {
  it("라벨 값과 무관하게 키가 있으면 개인 노드다", () => {
    expect(isPrivateNode(PRIVATE)).toBe(true);
    expect(isPrivateNode({ metadata: { labels: { "lab.node/private": "" } } })).toBe(true);
    expect(isPrivateNode(PUBLIC)).toBe(false);
    expect(isPrivateNode({})).toBe(false);
  });

  it("목록 모양은 유지하고 개인 노드만 뺀다", () => {
    const out = withoutPrivateNodes(NODES);
    expect(out.kind).toBe("NodeList");
    expect(out.items.map((n) => n.metadata.name)).toEqual(["worker-gpu-a"]);
    expect(withoutPrivateNodes(null)).toBeNull();
  });

  it("개인 노드에 뜬 파드만 빼고 미스케줄 파드는 남긴다", () => {
    const names = privateNodeNames(NODES);
    expect([...names]).toEqual(["worker-private"]);
    expect(withoutPodsOn(PODS, names).items.map((p) => p.metadata.name)).toEqual(["pub", "pending"]);
  });
});

describe("포털 화면에서 개인 노드가 빠진다", () => {
  it("/cluster 수집: 노드와 그 노드의 파드가 없다", async () => {
    const client = {
      getJson: async <T,>(path: string): Promise<T> =>
        (path.includes("/api/v1/nodes") ? NODES : path.includes("/api/v1/pods") ? PODS : { items: [] }) as T,
    };
    const snap = await collectCluster(client);
    expect(snap.nodes.map((n) => n.name)).toEqual(["worker-gpu-a"]);
    expect(JSON.stringify(snap.consumers)).not.toContain("priv");
  });

  it("GPU 클래스 집계가 개인 노드를 세지 않는다", () => {
    expect(summarizeGpuClasses(NODES)).toEqual([{ gpuClass: "a5000-24g", nodes: 1, maxGpusPerNode: 1, cordonedNodes: 0 }]);
  });

});

describe("개인 노드 큐", () => {
  it("/cluster 큐 목록에서 lab.node/private 라벨이 붙은 ClusterQueue 를 뺀다", async () => {
    const { toQueueViews } = await import("@/lib/cluster/queues");
    const cq = (name: string, labels: Record<string, string> = {}) => ({ metadata: { name, labels }, spec: { resourceGroups: [] } });
    const views = toQueueViews({ items: [cq("team-a-cq"), cq("private-cq", { "lab.node/private": "lab-user" })] });
    expect(views.map((v) => v.name)).toEqual(["team-a-cq"]);
  });
});
