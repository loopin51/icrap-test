import type { GpuClass, JobImage } from "./types";

// 이미지 카탈로그. 관리자 화면이 아니라 코드(리뷰 대상)에 두는 이유: CUDA·드라이버·GPU 세대
// 호환은 실측으로만 판정할 수 있는 사실이다(spec §4.2).
//
// 근거(2026-09-14): worker-gpu-b 드라이버 580.173 의 최대 CUDA 는 13.0 → cuda13.2 이미지는 뜨지 않는다.
// RTX 5080(Blackwell)은 CUDA 12.8 이상 빌드가 필요 → cuda12.6 이미지는 뜨지만 첫 커널 호출에서
// "no kernel image is available" 로 죽는다. a5000-24g·mig-24g 호환은 세대 기준 추정이고 Phase B 에서 실측한다.
// ⚠️ 항목을 추가하면 worker-gpu-b 에서 torch.cuda.is_available() + 행렬 곱으로 확인할 것.
export const JOB_IMAGES: JobImage[] = [
  {
    id: "pytorch-2.14-cu130",
    image: "pytorch/pytorch:2.14.0-cuda13.0-cudnn9-runtime",
    label: "PyTorch 2.14 · CUDA 13.0",
    gpuClasses: ["rtx5080-16g", "a5000-24g", "mig-24g"],
  },
  {
    id: "pytorch-2.11-cu128",
    image: "pytorch/pytorch:2.11.0-cuda12.8-cudnn9-runtime",
    label: "PyTorch 2.11 · CUDA 12.8",
    gpuClasses: ["rtx5080-16g", "a5000-24g", "mig-24g"],
  },
  {
    id: "python-3.12-cpu",
    image: "python:3.12-slim",
    label: "Python 3.12 (CPU 전용)",
    gpuClasses: [],
  },
];

export const DEFAULT_IMAGE_ID = "pytorch-2.14-cu130";

export function findImage(id: string): JobImage | null {
  return JOB_IMAGES.find((i) => i.id === id) ?? null;
}

// GPU 잡이면 허용 클래스 중 하나에서라도 도는 이미지만 준다. CPU 잡은 전부(PyTorch 도 CPU 에서 돈다).
export function imagesFor(gpus: number, allowed: GpuClass[]): JobImage[] {
  if (gpus === 0) return JOB_IMAGES;
  return JOB_IMAGES.filter((i) => i.gpuClasses.some((c) => allowed.includes(c)));
}
