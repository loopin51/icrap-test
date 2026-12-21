// used 가 null 인 것은 "0" 과 의미가 다르다 — metrics-server 를 못 읽었다는 뜻이다.
// 0 으로 뭉개면 "아무도 안 쓰는 중"으로 잘못 읽힌다.
export interface Amount { allocatable: number; requested: number; used: number | null }

export interface NodeView {
  name: string;
  gpuClass: string | null;
  cpu: Amount;
  memory: Amount;
  gpu: { allocatable: number; requested: number };
  // 연결 상태(Ready 조건). true = Ready, false = NotReady 또는 Unknown(컨트롤 플레인이 kubelet 소식을 못 들음 = 끊김),
  // null = Ready 조건 자체가 없음(판정 불가 — 끊김으로 뭉개지 않는다). readySince 는 그 상태가 된 시각(lastTransitionTime).
  ready: boolean | null;
  readySince: string | null;
  managementPlane: boolean;
}

export interface ConsumerView {
  // 파드 하나를 가리키는 값(React key 용). name 은 소유자별로만 유일한 Coder 워크스페이스 이름이고, Recreate 롤아웃 중에는
  // 같은 워크스페이스 파드가 잠깐 둘이라 name·owner 로도 겹친다. 외부 API(/api/v1)에는 싣지 않는다.
  id: string;
  kind: "workspace" | "job";
  name: string;
  namespace: string;
  owner: string | null;
  cpu: number;
  memory: number;
  gpu: number;
  status: string;
  // 우선순위가 0 보다 낮다 — 다른 작업이 자리를 요청하면 내려간다.
}

export interface QueueView {
  name: string;
  cohort: string | null;
  pendingWorkloads: number;
  resources: Array<{ flavor: string; name: string; nominal: number; used: number; borrowed: number }>;
}

export interface ClusterSnapshot {
  nodes: NodeView[];
  queues: QueueView[];
  consumers: ConsumerView[];
  collectedAt: string;
  degraded: string[];
  // 자동 갱신이 불가능한 토큰이라 만료를 미리 보여줘야 한다 — lib/k8s/token-expiry.ts 참고.
  tokenDaysRemaining: number | null;
}
