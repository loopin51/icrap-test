import { describe, it, expect } from "vitest";
import { aggregateNodes } from "@/lib/cluster/nodes";

const nodes = {
  items: [{
    metadata: { name: "ws1", labels: { "lab.gpu/class": "mig-24g" } },
    status: { allocatable: { cpu: "8", memory: "16Gi", "nvidia.com/gpu": "8" } },
  }],
};

const pods = {
  items: [
    { metadata: { name: "a", namespace: "workloads" }, spec: { nodeName: "ws1", containers: [{ resources: { requests: { cpu: "500m", memory: "1Gi", "nvidia.com/gpu": "1" } } }] }, status: { phase: "Running" } },
    { metadata: { name: "b", namespace: "workloads" }, spec: { nodeName: "ws1", containers: [{ resources: { requests: { cpu: "250m", memory: "512Mi" } } }] }, status: { phase: "Running" } },
  ],
};

const metrics = { items: [{ metadata: { name: "ws1" }, usage: { cpu: "2813000000n", memory: "4Gi" } }] };

describe("aggregateNodes", () => {
  it("노드 용량·요청·사용을 합산한다", () => {
    const [n] = aggregateNodes(nodes, pods, metrics);
    expect(n.name).toBe("ws1");
    expect(n.gpuClass).toBe("mig-24g");
    expect(n.cpu.allocatable).toBe(8);
    expect(n.cpu.requested).toBe(0.75);          // 500m + 250m
    expect(n.cpu.used).toBeCloseTo(2.813);
    expect(n.memory.requested).toBe(1024 ** 3 + 512 * 1024 ** 2);
    expect(n.gpu).toEqual({ allocatable: 8, requested: 1 });
  });


  it("metrics 가 없으면 used 는 null — 0 으로 두면 '안 쓰는 중'으로 오해된다", () => {
    const [n] = aggregateNodes(nodes, pods, null);
    expect(n.cpu.used).toBeNull();
    expect(n.memory.used).toBeNull();
    expect(n.cpu.requested).toBe(0.75);          // 요청은 계속 보인다
  });

  it("종료된 파드는 요청량에서 뺀다 — 자원을 잡고 있지 않다", () => {
    const withDead = { items: [...pods.items, { metadata: { name: "c", namespace: "workloads" }, spec: { nodeName: "ws1", containers: [{ resources: { requests: { cpu: "4" } } }] }, status: { phase: "Succeeded" } }] };
    expect(aggregateNodes(nodes, withDead, metrics)[0].cpu.requested).toBe(0.75);
  });

  it("다른 노드의 파드는 섞이지 않는다", () => {
    const other = { items: [{ metadata: { name: "x", namespace: "workloads" }, spec: { nodeName: "ws2", containers: [{ resources: { requests: { cpu: "4" } } }] }, status: { phase: "Running" } }] };
    expect(aggregateNodes(nodes, other, metrics)[0].cpu.requested).toBe(0);
  });

  it("GPU 라벨이 없으면 gpuClass 는 null", () => {
    const plain = { items: [{ metadata: { name: "cp", labels: {} }, status: { allocatable: { cpu: "4", memory: "8Gi" } } }] };
    const [n] = aggregateNodes(plain, { items: [] }, null);
    expect(n.gpuClass).toBeNull();
    expect(n.gpu.allocatable).toBe(0);
  });

  it("lab.gpu/class 값이 문자 그대로 'none' 이어도 null 로 본다 — 'none' 은 taxonomy 상 값이지 라벨 부재가 아니다", () => {
    // 실측: 컨트롤플레인 노드가 lab.gpu/class: none 을 달고 있다. 그대로 두면 UI 가 "none"
    const controlPlane = { items: [{ metadata: { name: "cp", labels: { "lab.gpu/class": "none" } }, status: { allocatable: { cpu: "4", memory: "8Gi" } } }] };
    const [n] = aggregateNodes(controlPlane, { items: [] }, null);
    expect(n.gpuClass).toBeNull();
  });

  it("control-plane 라벨이 있으면 관리 서버로 표시하고 맨 뒤로 보낸다(나머지 순서는 그대로)", () => {
    const node = (name: string, labels: Record<string, string>) => ({ metadata: { name, labels }, status: { allocatable: { cpu: "4", memory: "8Gi" } } });
    const out = aggregateNodes({ items: [
      node("cp", { "node-role.kubernetes.io/control-plane": "true", "lab.node/role": "cpu", "lab.gpu/class": "none" }),
      node("w1", { "lab.gpu/class": "a5000-24g" }),
      node("w2", { "lab.node/role": "cpu" }),
    ] }, { items: [] }, null);
    expect(out.map((n) => [n.name, n.managementPlane])).toEqual([["w1", false], ["w2", false], ["cp", true]]);
  });

  it("한 노드만 스크랩되지 않은 상황 — metrics 리스트는 있지만 이 노드는 빠진 경우", () => {
    // metrics 가 다른 노드 ws2 의 데이터는 있지만 ws1 은 없는 상황
    const partialMetrics = { items: [{ metadata: { name: "ws2" }, usage: { cpu: "1000000000n", memory: "2Gi" } }] };
    const [n] = aggregateNodes(nodes, pods, partialMetrics);
    // ws1 의 사용량은 측정되지 않았으므로 null 이어야 한다 (0 이 아님)
    expect(n.cpu.used).toBeNull();
    expect(n.memory.used).toBeNull();
    // 요청량은 여전히 계산되어야 한다
    expect(n.cpu.requested).toBe(0.75);
  });

  it("Ready 조건으로 연결 상태를 읽는다 — Unknown 은 끊김, 조건이 없으면 판정 불가(null)", () => {
    const at = "2026-10-09T01:00:00Z";
    const mk = (name: string, status?: string) => ({
      metadata: { name },
      status: { allocatable: { cpu: "1", memory: "1Gi" }, conditions: status ? [{ type: "MemoryPressure", status: "False" }, { type: "Ready", status, lastTransitionTime: at }] : [] },
    });
    const out = aggregateNodes({ items: [mk("up", "True"), mk("down", "False"), mk("lost", "Unknown"), mk("blank")] }, { items: [] }, null);
    expect(out.map((n) => [n.name, n.ready, n.readySince])).toEqual([
      ["up", true, at],
      ["down", false, at],
      ["lost", false, at],
      ["blank", null, null],
    ]);
  });
});
