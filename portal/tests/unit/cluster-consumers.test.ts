import { describe, it, expect } from "vitest";
import { listConsumers } from "@/lib/cluster/consumers";

const pod = (over: Record<string, unknown> = {}) => ({
  metadata: { name: "cpu-alice-box", namespace: "workloads", labels: { "coder.workspace": "box", "coder.owner": "alice" } },
  spec: { containers: [{ resources: { requests: { cpu: "500m", memory: "1Gi", "nvidia.com/gpu": "1" } } }] },
  status: { phase: "Running" },
  ...over,
});

describe("listConsumers", () => {
  it("워크스페이스 파드의 소유자와 요청량을 읽는다", () => {
    const [c] = listConsumers({ items: [pod()] });
    expect(c).toMatchObject({ kind: "workspace", name: "box", namespace: "workloads", owner: "alice", cpu: 0.5, gpu: 1, status: "Running" });
    expect(c.memory).toBe(1024 ** 3);
  });

  it("같은 이름의 워크스페이스라도 id 가 다르다 — 소유자가 달라도, Recreate 롤아웃 중 파드가 둘이어도", () => {
    const mk = (name: string, uid: string | undefined, owner: string) =>
      pod({ metadata: { name, namespace: "workloads", uid, labels: { "coder.workspace": "dev", "coder.owner": owner } } });
    const list = listConsumers({
      items: [mk("ws-alice-dev-aaaa", "uid-1", "alice"), mk("ws-bob-dev-bbbb", "uid-2", "bob"), mk("ws-bob-dev-cccc", "uid-3", "bob")],
    });
    expect(list).toHaveLength(3);
    expect(new Set(list.map((c) => c.id)).size).toBe(3);
    expect(list.every((c) => c.name === "dev")).toBe(true);
  });

  it("uid 가 없으면 네임스페이스/파드 이름을 id 로 쓴다", () => {
    const [c] = listConsumers({ items: [pod()] });
    expect(c.id).toBe("workloads/cpu-alice-box");
  });

  it("coder.workspace 라벨이 없으면 잡으로 본다", () => {
    const [c] = listConsumers({ items: [pod({ metadata: { name: "train-1", namespace: "team-a", labels: {} } })] });
    expect(c.kind).toBe("job");
    expect(c.name).toBe("train-1");
    expect(c.owner).toBeNull();
  });

  it("라벨이 없어도 목록에서 빼지 않는다 — 자원은 실제로 점유 중이다", () => {
    const list = listConsumers({ items: [pod({ metadata: { name: "old-ws", namespace: "workloads", labels: { "coder.workspace": "old-ws" } } })] });
    expect(list).toHaveLength(1);
    expect(list[0].owner).toBeNull();
    expect(list[0].cpu).toBe(0.5);
  });

  it("종료된 파드는 뺀다", () => {
    expect(listConsumers({ items: [pod({ status: { phase: "Succeeded" } })] })).toHaveLength(0);
  });

  it("자원을 전혀 요청하지 않은 파드는 뺀다 — 목록이 시스템 파드로 뒤덮이면 못 읽는다", () => {
    expect(listConsumers({ items: [pod({ spec: { containers: [{ resources: {} }] } })] })).toHaveLength(0);
  });

  it("실제 요청량이 있어도 kube-system 인프라 파드(관련 라벨 없음)는 뺀다", () => {
    // 실측(2026-09-03): longhorn/coder/kueue-controller/coredns/metrics-server/gpu-operator 등
    // 10개 인프라 파드가 requests 를 선언하고 있어 목록을 뒤덮었다.
    const infra = pod({
      metadata: { name: "coredns-abc123", namespace: "kube-system", labels: { "k8s-app": "kube-dns" } },
      spec: { containers: [{ resources: { requests: { cpu: "100m", memory: "70Mi" } } }] },
    });
    expect(listConsumers({ items: [infra] })).toHaveLength(0);
  });

  it("workloads 네임스페이스면 라벨이 없어도 포함한다", () => {
    const bare = pod({
      metadata: { name: "bare-job", namespace: "workloads", labels: {} },
      spec: { containers: [{ resources: { requests: { cpu: "1" } } }] },
    });
    const [c] = listConsumers({ items: [bare] });
    expect(c).toMatchObject({ kind: "job", name: "bare-job", namespace: "workloads" });
  });

  it("kueue.x-k8s.io/queue-name 라벨만으로도 Kueue 잡을 포함한다", () => {
    const kueueJob = pod({
      metadata: { name: "train-job", namespace: "team-a", labels: { "kueue.x-k8s.io/queue-name": "team-a-lq" } },
      spec: { containers: [{ resources: { requests: { cpu: "2" } } }] },
    });
    const [c] = listConsumers({ items: [kueueJob] });
    expect(c).toMatchObject({ kind: "job", name: "train-job", namespace: "team-a" });
  });

  it("관리자 큐의 잡 파드도 포함한다 — Kueue 는 파드에 queue-name 이 아니라 local-queue-name 을 붙인다(2026-10-17 실측)", () => {
    const adminJob = pod({
      metadata: {
        name: "probe-abc12-xyz", namespace: "admin",
        labels: { "lab.owner": "u1", "lab.job/managed-by": "portal", "kueue.x-k8s.io/local-queue-name": "admin-lq", "kueue.x-k8s.io/cluster-queue-name": "admin-cq" },
      },
      spec: { containers: [{ resources: { requests: { cpu: "4", "nvidia.com/gpu": "1" } } }] },
    });
    const [c] = listConsumers({ items: [adminJob] });
    expect(c).toMatchObject({ kind: "job", name: "probe-abc12-xyz", namespace: "admin", gpu: 1 });
  });

  it("local-queue-name 라벨만 있어도 Kueue 잡으로 포함한다(새 잡 네임스페이스가 목록에 빠져도)", () => {
    const j = pod({
      metadata: { name: "x-job", namespace: "team-z", labels: { "kueue.x-k8s.io/local-queue-name": "team-z-lq" } },
      spec: { containers: [{ resources: { requests: { cpu: "1" } } }] },
    });
    expect(listConsumers({ items: [j] })).toHaveLength(1);
  });

  it("GPU 요청이 큰 순서로 정렬한다 — 희소 자원이 위에 와야 한다", () => {
    const small = pod({ metadata: { name: "s", namespace: "workloads", labels: { "coder.workspace": "s", "coder.owner": "b" } }, spec: { containers: [{ resources: { requests: { cpu: "4" } } }] } });
    const names = listConsumers({ items: [small, pod()] }).map((c) => c.name);
    expect(names[0]).toBe("box");   // GPU 1 이 CPU 4 보다 앞
  });
});
