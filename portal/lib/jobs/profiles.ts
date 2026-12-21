import type { GpuClass } from "./types";

export interface Share { cpu: number; memoryGi: number }

// GPU 1장당 CPU·메모리 몫(spec §4.3). 연구원이 입력하지 않고 플랫폼이 정한다.
// 몫을 GPU 비율로 고정하면 한 잡이 CPU 를 과하게 가져가 옆 GPU 가 CPU 부족으로 노는 일이
// 구조적으로 생기지 않는다. 제출 시점마다 노드 여유로 동적 계산하지 않는다 — 같은 잡이 시점에
// 따라 다른 자원을 받으면 OOM 을 재현할 수 없다.
//
// rtx5080-16g: worker-gpu-b GPU 2장. 2026-10-17 부터 워커마다 kubelet system-reserved cpu=2 라 allocatable 은 21코어이고,
//   Longhorn instance-manager 가 2.76코어(코어의 12%)를 먼저 예약해 남는 양이 18.2코어다(사용자 결정으로 장당 10 → 9).
//   2장 합 18코어·48GiB. 여유가 0.2코어뿐이라 phy 에 시스템 파드가 늘면 2장 잡이 다시 안 들어간다.
//   1장 잡에서 a5000 과 함께 허용하면 min(8, 9) = 8 이라 그대로다.
// a5000-24g: worker-gpu-a·worker-gpu-c(40스레드·123GiB, A5000 1장)가 2026-09-27 에 들어왔다. 몫은 노드에 비해 작게 둔 채다.
// mig-24g: 노드가 아직 없다. WS1 이 들어오면 노드 모양을 실측해 확정한다.
// ⚠️ 몫을 바꾸면 Kueue 팀 쿼터(terraform/modules/kueue 의 team_cpu_nominal·team_memory_nominal)도 다시 계산한다 —
//    잡 하나가 팀 몫보다 크면 그 잡은 다른 팀 몫을 빌려야만 돈다(2026-10-01 까지 GPU 잡이 그 상태였다).
// ⚠️ 노드가 늘면 이 표를 다시 설계한다. 특히 MIG 는 "GPU 1장당" 이라는 단위 자체가 달라진다(spec §9).
export const GPU_SHARE: Record<GpuClass, Share> = {
  "rtx5080-16g": { cpu: 9, memoryGi: 24 },
  "a5000-24g": { cpu: 8, memoryGi: 32 },
  "mig-24g": { cpu: 6, memoryGi: 24 },
};

export const CPU_ONLY_SHARE: Share = { cpu: 4, memoryGi: 16 };

// 잡 파드가 노드 루트 디스크(`/var/lib/rancher`)에 무제한으로 쓰는 것을 막는다.
// 팀 ns LimitRange 는 cpu·memory 만 주고 ResourceQuota 도 없고 Kueue 도 이 자원을 세지 않는다 —
// 상한이 여기밖에 없다. 초과하면 kubelet 이 **그 파드만** 퇴출하고 노드는 산다.
// ⚠️ 연구원이 `$RUN_DIR`(공유 볼륨) 대신 상대 경로로 쓰는 것이 흔한 습관이다 — 노드 루트가 차면
//    2026-08-10 DiskPressure 사고가 재현된다. 잡은 워커 루트에만 뜬다(2026-09-30 부터 컨트롤플레인 제외).
// 2026-10-01 에 20Gi → 200Gi 로 올렸다(사용자 결정). `/workspace` 가 `/shared`(HDD)에서 복사한 데이터셋·
// 체크포인트를 NVMe 로 올려 쓰는 작업 공간이기 때문이다. Kueue 팀 쿼터(`team_ephemeral_nominal`)와 같이 바꿀 것.
export const EPHEMERAL_STORAGE = "200Gi";

export interface ResourcePlan {
  requests: Record<string, string>;
  limits: Record<string, string>;
  shmSizeLimit: string;
}

export function planResources(gpus: number, allowed: GpuClass[]): ResourcePlan {
  if (gpus === 0) {
    const mem = `${CPU_ONLY_SHARE.memoryGi}Gi`;
    return {
      requests: { cpu: String(CPU_ONLY_SHARE.cpu), memory: mem, "ephemeral-storage": EPHEMERAL_STORAGE },
      limits: { memory: mem, "ephemeral-storage": EPHEMERAL_STORAGE },
      shmSizeLimit: `${CPU_ONLY_SHARE.memoryGi * 512}Mi`,
    };
  }
  if (allowed.length === 0) throw new Error("GPU 잡인데 허용 GPU 클래스가 없습니다");
  // 허용 클래스 중 가장 작은 몫 — Kueue 가 어느 클래스에 배정해도 그 노드에 들어가야 한다.
  const cpu = Math.min(...allowed.map((c) => GPU_SHARE[c].cpu)) * gpus;
  const memoryGi = Math.min(...allowed.map((c) => GPU_SHARE[c].memoryGi)) * gpus;
  const mem = `${memoryGi}Gi`;
  return {
    requests: { cpu: String(cpu), memory: mem, "nvidia.com/gpu": String(gpus), "ephemeral-storage": EPHEMERAL_STORAGE },
    // CPU limit 은 두지 않는다 — 데이터 로더가 순간적으로 더 쓰는 것을 막을 이유가 없다.
    limits: { memory: mem, "nvidia.com/gpu": String(gpus), "ephemeral-storage": EPHEMERAL_STORAGE },
    // /dev/shm = 메모리 요청의 절반. Mi 로 적어 소수 Gi 를 피한다.
    shmSizeLimit: `${memoryGi * 512}Mi`,
  };
}
