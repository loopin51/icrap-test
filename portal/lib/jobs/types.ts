// 잡 UI 공용 타입. 클라이언트 컴포넌트도 import 하므로 서버 전용 모듈(pg, node:https)을 여기 두지 않는다.
import type { JobQueueKind } from "./job-namespace";

export type GpuClass = "rtx5080-16g" | "a5000-24g" | "mig-24g";
export const ALL_GPU_CLASSES: GpuClass[] = ["rtx5080-16g", "a5000-24g", "mig-24g"];

export type VramNeed = "any" | "24g";
export type Priority = "low" | "high";
export type LogContainer = "git-clone" | "uv-install" | "main";
// 보여 주는 순서다(가장 자주 보는 것부터). uv-install 은 2026-10-11 에 더해졌다 — 그 전 잡의 파드에는 없다.
export const LOG_CONTAINERS: LogContainer[] = ["main", "uv-install", "git-clone"];

export interface JobImage {
  id: string;
  image: string;          // 태그 고정
  label: string;
  gpuClasses: GpuClass[]; // 이 이미지가 실제로 도는 클래스. CPU 전용이면 []
}

export interface GpuClassInfo {
  gpuClass: GpuClass;
  nodes: number;
  maxGpusPerNode: number;
  cordonedNodes: number;
}

// 연구원이 폼으로 보내는 것. 네임스페이스·소유자·우선순위는 여기 없다 — JobContext 에서만 온다.
export interface JobInput {
  name: string;
  repo: string;
  ref: string | null;
  command: string;
  gpus: number;
  imageId: string;
  vram: VramNeed;
}

export interface JobContext {
  namespace: string;
  queueName: string;
  ownerId: string;
  ownerEmail: string;
  jobName: string;
  allowedGpuClasses: GpuClass[];
  priority: Priority;
  maxRuntimeHours: number;
}

export interface ContainerSpec {
  name: string;
  image: string;
  command: string[];
  workingDir?: string;
  env: Array<{ name: string; value: string }>;
  resources?: { requests: Record<string, string>; limits: Record<string, string> };
  volumeMounts: Array<{ name: string; mountPath: string; readOnly?: boolean }>;
  securityContext: { allowPrivilegeEscalation: false };
}

export interface JobManifest {
  apiVersion: "batch/v1";
  kind: "Job";
  metadata: { name: string; namespace: string; labels: Record<string, string>; annotations: Record<string, string> };
  spec: {
    suspend: true;
    backoffLimit: 0;
    // 선점(파드 삭제)을 실패로 세지 않는다 — manifest.ts 주석 참고.
    podFailurePolicy: { rules: Array<{ action: "Ignore"; onPodConditions: Array<{ type: "DisruptionTarget" }> }> };
    activeDeadlineSeconds: number;
    ttlSecondsAfterFinished: number;
    template: {
      metadata: { labels: Record<string, string> };
      spec: {
        restartPolicy: "Never";
        automountServiceAccountToken: false;
        affinity: { nodeAffinity: Record<string, unknown> };
        initContainers: ContainerSpec[];
        containers: ContainerSpec[];
        volumes: Array<Record<string, unknown>>;
      };
    };
  };
}

export type JobPhase = "queued" | "requeued" | "waiting_node" | "preparing" | "running" | "succeeded" | "failed" | "unknown";
// evicted: 노드가 파드를 퇴출했는데 프로세스가 SIGTERM 에 코드 0 으로 끝나 Job 이 Complete 가 된 경우(lib/jobs/evictions.ts).
export type FailureKind = "oom" | "deadline" | "clone" | "exit" | "evicted";

export interface JobStatus {
  phase: JobPhase;
  reason: string | null;
  failure: FailureKind | null;
  gpuClass: string | null;   // Kueue 가 배정한 flavor. 아직 배정 전이면 null
  preemptions: number;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface JobView {
  /**
   * k8s Job 의 metadata.uid. 같은 이름이 다시 쓰일 수 있으므로 잡을 가리키는 식별자는 이름이 아니라 이 값이다
   */
  uid: string | null;
  namespace: string;
  name: string;
  ownerId: string | null;
  ownerEmail: string | null;
  repo: string;
  ref: string | null;
  imageId: string;
  command: string;
  gpus: number;
  vram: VramNeed;
  priority: Priority;
  createdAt: string | null;
  status: JobStatus;
  /**
   * 큐에서 기다리는 잡의 순번(0부터) + 같은 팀 큐의 대기 총수. 기다리지 않는 잡은 `null` 이고,
   * 순번을 **읽지 못했을 때도** `null` 이다(화면은 그때 사유만 보여준다 — 0 으로 뭉개지 않는다).
   */
  queuePosition: QueueSlot | null;
}

export interface QueueSlot {
  /** 0 부터 세는 LocalQueue 내 위치(Kueue visibility API 의 `positionInLocalQueue`). 화면에서 +1 해 보여준다. */
  position: number;
  /** 같은 팀 큐에서 기다리는 총 개수. "3번째 / 5개 대기" 처럼 맥락을 준다. */
  pending: number;
}

export interface JobListResult { jobs: JobView[]; degraded: string[] }

export interface JobOptions {
  /** 제출될 네임스페이스. 팀이 없는 관리자는 관리자 ns, 팀이 없는 연구원은 null. */
  team: string | null;
  /** team 이 팀 큐인지 관리자 큐인지. 관리자 큐는 자기 몫이 0 이라 빈 자원만 빌린다. */
  queue: JobQueueKind | null;
  images: JobImage[];
  defaultImageId: string;
  gpuClasses: GpuClassInfo[] | null;   // null = 노드를 읽지 못함 → GPU 잡 제출 불가
  cordonedGpuNodes: number | null;
  tokenDaysRemaining: number | null;
}

// k8s 원본 객체 중 이 코드가 읽는 필드만.
export interface RawCondition { type?: string; status?: string; reason?: string; message?: string; lastTransitionTime?: string }

export interface RawJob {
  metadata?: {
    name?: string; namespace?: string; uid?: string; creationTimestamp?: string;
    labels?: Record<string, string>; annotations?: Record<string, string>;
  };
  status?: { conditions?: RawCondition[]; startTime?: string; completionTime?: string };
}

export interface RawWorkload {
  metadata?: { ownerReferences?: Array<{ uid?: string }> };
  spec?: { active?: boolean; queueName?: string };
  status?: {
    conditions?: RawCondition[];
    requeueState?: { count?: number };
    admission?: { podSetAssignments?: Array<{ flavors?: Record<string, string> }> };
  };
}

interface RawContainerState {
  running?: { startedAt?: string };
  waiting?: { reason?: string; message?: string };
  terminated?: { exitCode?: number; reason?: string; finishedAt?: string };
}

export interface RawPod {
  metadata?: { name?: string; uid?: string; creationTimestamp?: string; deletionTimestamp?: string; labels?: Record<string, string> };
  status?: {
    phase?: string;
    conditions?: RawCondition[];
    initContainerStatuses?: Array<{ name?: string; state?: RawContainerState }>;
    containerStatuses?: Array<{ name?: string; state?: RawContainerState }>;
  };
}

// core/v1 Event 중 이 코드가 읽는 필드만(퇴출 감지용).
export interface RawEvent {
  reason?: string;
  message?: string;
  involvedObject?: { kind?: string; name?: string; uid?: string };
}
