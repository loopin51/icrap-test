import { K8sError } from "@/lib/k8s/client";
import { recordAudit } from "@/lib/admin/audit";
import type { K8sReader } from "./namespaces";
import { findImage } from "./images";
import { NODES_PATH, allowedGpuClasses, summarizeGpuClasses } from "./gpu-classes";
import { buildJobManifest, randomSuffix } from "./manifest";
import type { GpuClass, JobInput, Priority } from "./types";

export interface K8sWriter extends K8sReader {
  postJson<T>(path: string, body: unknown): Promise<T>;
  deleteJson<T>(path: string): Promise<T>;
  getText(path: string): Promise<string>;
}

export type SubmitErrorCode =
  | "shared_volume_unavailable" | "gpu_classes_unavailable" | "no_gpu_class_available"
  | "unknown_image" | "job_rejected" | "submit_unknown"
  // 이름을 호출자가 정하는 API 제출에서만 난다. 화면 경로는 접미사를 바꿔 재시도하므로 여기 닿지 않는다.
  | "job_exists";

export class JobSubmitError extends Error {
  code: SubmitErrorCode;
  status: number;
  /**
   * 업스트림(k8s) 원문. **로그 전용**이다 — message 는 호출자(브라우저·외부 API)에게 그대로 나가도 되는 우리 문구이고,
   * 내부 주소·서비스 계정 이름이 든 원문은 여기에만 둔다.
   */
  upstream?: string;
  constructor(code: SubmitErrorCode, status: number, message: string, upstream?: string) {
    super(message);
    this.name = "JobSubmitError";
    this.code = code;
    this.status = status;
    this.upstream = upstream;
  }
}

export interface SubmitArgs {
  writer: K8sWriter;
  reader: K8sReader | null;   // portal-reader. GPU 잡의 허용 클래스 계산에만 쓴다
  input: JobInput;
  actorUserId: string;
  actorEmail: string;
  team: string;
  priority: Priority;
  maxRuntimeHours: number;
  /** 화면 경로는 난수 접미사를 붙인다. **null 이면 이름을 그대로 쓴다(API 의 멱등 제출)**. */
  suffix?: (() => string) | null;
  /** 감사 detail 에 덧붙일 값. API 경로가 via/tokenId 를 남기는 데 쓴다(화면은 넘기지 않는다). */
  auditExtra?: Record<string, unknown>;
}

const isAuth = (e: unknown) => e instanceof K8sError && (e.status === 401 || e.status === 403);

export async function submitJob(a: SubmitArgs): Promise<{ namespace: string; name: string }> {
  // API 경로는 접미사를 붙이지 않는다. 그래야 CI 가 타임아웃 뒤 재시도해도 같은 이름이라
  // k8s 가 409 를 주고 잡이 둘 생기지 않는다.
  const deterministic = a.suffix === null;
  const suffix = a.suffix ?? randomSuffix;

  // 1) 공유 볼륨 사전 확인. 없으면 admit 된 잡의 파드가 ContainerCreating 에서 멈춘 채 쿼터만 붙잡는다.
  try {
    const pvc = await a.writer.getJson<{ status?: { phase?: string } }>(`/api/v1/namespaces/${a.team}/persistentvolumeclaims/shared`);
    if (pvc.status?.phase !== "Bound") {
      throw new JobSubmitError("shared_volume_unavailable", 409, `팀 공유 볼륨이 준비되지 않았습니다(${pvc.status?.phase ?? "상태 없음"})`);
    }
  } catch (e) {
    if (e instanceof JobSubmitError || isAuth(e)) throw e;
    if (e instanceof K8sError && e.status === 404) throw new JobSubmitError("shared_volume_unavailable", 409, "팀 공유 볼륨이 없습니다");
    throw e;
  }

  // 2) 허용 GPU 클래스. 계산할 수 없으면 GPU 잡을 받지 않는다 — 노드 없는 flavor 로 admit 되는 사고가 다시 열린다.
  const image = findImage(a.input.imageId);
  // 정상 경로에서는 zod 가 먼저 막는다(방어 겹). 그래도 `job_rejected`(=클러스터가 거부함)와 같은
  // 코드를 쓰면 화면이 잘못된 문구를 고르므로 코드를 나눈다.
  if (!image) throw new JobSubmitError("unknown_image", 400, `카탈로그에 없는 이미지: ${a.input.imageId}`);
  let allowed: GpuClass[] = [];
  if (a.input.gpus > 0) {
    if (!a.reader) throw new JobSubmitError("gpu_classes_unavailable", 503, "클러스터 읽기 접근이 설정되지 않아 GPU 잡을 받을 수 없습니다");
    let nodes: unknown;
    try {
      nodes = await a.reader.getJson<unknown>(NODES_PATH);
    } catch (e) {
      throw new JobSubmitError("gpu_classes_unavailable", 503, "노드 정보를 읽지 못해 GPU 잡을 받을 수 없습니다", (e as Error).message);
    }
    allowed = allowedGpuClasses(summarizeGpuClasses(nodes), a.input.gpus, a.input.vram).filter((c) => image.gpuClasses.includes(c));
    if (allowed.length === 0) {
      throw new JobSubmitError("no_gpu_class_available", 400, "조건(GPU 장수·VRAM·이미지)을 만족하는 GPU 노드가 없습니다");
    }
  }

  // 3) 기록을 먼저 쓴다. 실패하면 만들지 않는다.
  let name = deterministic ? a.input.name : `${a.input.name}-${suffix()}`;
  const detail = {
    ...(a.auditExtra ?? {}),
    repo: a.input.repo, ref: a.input.ref, imageId: a.input.imageId, command: a.input.command,
    gpus: a.input.gpus, vram: a.input.vram, allowedGpuClasses: allowed, priority: a.priority,
    maxRuntimeHours: a.maxRuntimeHours, actorEmail: a.actorEmail,
  };
  const entry = { actorUserId: a.actorUserId, targetType: "job" as const, detail };
  await recordAudit({ ...entry, action: "job_submit_requested", targetId: `${a.team}/${name}` });

  const create = (jobName: string) =>
    a.writer.postJson(`/apis/batch/v1/namespaces/${a.team}/jobs`, buildJobManifest(a.input, {
      namespace: a.team, queueName: `${a.team}-lq`, ownerId: a.actorUserId, ownerEmail: a.actorEmail,
      jobName, allowedGpuClasses: allowed, priority: a.priority, maxRuntimeHours: a.maxRuntimeHours,
    }));

  try {
    try {
      await create(name);
    } catch (e) {
      if (!(e instanceof K8sError && e.status === 409)) throw e;
      // 이름을 호출자가 정했다면 충돌은 "이미 있다" 는 사실이다 — 새 이름으로 바꾸면
      // 재시도가 곧 중복 제출이 된다.
      if (deterministic) throw new JobSubmitError("job_exists", 409, `같은 이름의 잡이 이미 있습니다: ${name}`);
      // 난수 접미사가 겹친 경우만 한 번 재시도한다. 반복하면 다른 원인의 409 를 가린다.
      name = `${a.input.name}-${suffix()}`;
      await create(name);
    }
  } catch (e) {
    await recordAudit({ ...entry, action: "job_submit_failed", targetId: `${a.team}/${name}`, detail: { ...detail, message: (e as Error).message } }).catch(() => {});
    if (isAuth(e)) throw e;
    // 이미 분류된 오류(job_exists 등)를 job_rejected 로 덮지 않는다.
    if (e instanceof JobSubmitError) throw e;
    // 생성 요청 타임아웃(504)은 잡이 실제로 만들어졌을 수 있다 — job_rejected(명백히 거부됨)로
    // 보고하면 사용자가 재제출해 잡이 둘이 된다(이름 접미사가 달라 409 도 안 난다).
    // status 0(lib/k8s/client.ts 의 req.on("error"))도 같은 부류다 — ECONNRESET/EPIPE 등으로
    // 소켓 자체가 끊긴 경우라, 요청 본문은 이미 나갔는데 apiserver 가 처리했는지 응답이 없어
    // 알 수 없다. "클러스터가 명시적으로 거부했다" 는 job_rejected 의 정의에 안 맞으므로 여기서
    // 닫는 쪽(submit_unknown)으로 분류한다.
    if (e instanceof K8sError && (e.status === 504 || e.status === 0)) throw new JobSubmitError("submit_unknown", 502, "클러스터가 제출을 확인해 주지 않았습니다 — 잡 목록을 확인한 뒤 다시 시도하세요", (e as Error).message);
    throw new JobSubmitError("job_rejected", 502, "클러스터가 잡을 거부했습니다", (e as Error).message);
  }

  // 결과 기록 실패는 삼킨다 — 잡은 이미 만들어졌고, 요청 기록이 남아 있다.
  await recordAudit({ ...entry, action: "job_submit", targetId: `${a.team}/${name}` }).catch(() => {});
  return { namespace: a.team, name };
}
