import { parseCpu, parseMemory } from "@/lib/k8s/quantity";
import { formatCores, formatBytes } from "@/lib/cluster/format";

// 템플릿이 coder_metadata 로 선언한 자기 스펙을 읽는다.
// Coder API 는 CPU/메모리 숫자를 스스로 주지 않는다(2026-09-04 실측) — 이 값들은
// 템플릿의 main.tf 가 locals.spec 에서 파드와 함께 내보낸 것이다.
// 이 모듈은 순수하다: I/O 도 네트워크 호출도 하지 않고 metadata 배열만 받아 값을 뽑아내므로
// 유닛 테스트로 완전히 검증된다. 단, "Coder 를 모른다"는 더 이상 사실이 아니다 — 아래
// CoderTemplateResource/CoderResourceMetadataItem 이 Coder API 응답의 wire shape 를 그대로
// 정의하고 있어, 이 모듈이 그 계약의 정의처(定義處)다. (타입을 lib/coder/types.ts 로 옮기는
// 안은 검토 후 기각 — 파싱 로직과 그 로직이 소비하는 타입을 분리할 이유가 없다.)

export interface CoderResourceMetadataItem { key: string; value: string; sensitive?: boolean }
export interface CoderTemplateResource {
  type: string;
  name: string;
  workspace_transition: string;
  metadata?: CoderResourceMetadataItem[];
}

export interface TemplateSpec {
  cpuRequest: string | null;
  cpuLimit: string | null;
  memoryRequest: string | null;
  memoryLimit: string | null;
  disk: string | null;
  // 홈과 별개로 마운트되는 데이터 디스크. **없는 템플릿이 정상**이다(cpu-* 는 홈 하나뿐).
  // null 은 "선언하지 않았다"이고, 화면에서는 행 자체를 내지 않는다 — 0 으로 뭉개면
  // "데이터 디스크 0 GiB"라는 없는 말을 하게 된다.
  dataDisk: string | null;
  gpu: number | null;
  gpuClass: string | null;
}

const PREFIX = "lab.spec.";

export function parseTemplateSpec(resources: CoderTemplateResource[]): TemplateSpec | null {
  // 같은 리소스가 start/stop 두 전이로 각각 온다(실측). start 만 보지 않으면 두 벌이 섞인다.
  const raw = new Map<string, string>();
  for (const r of resources) {
    if (r.workspace_transition !== "start") continue;
    for (const item of r.metadata ?? []) {
      if (item.key.startsWith(PREFIX)) raw.set(item.key.slice(PREFIX.length), item.value);
    }
  }
  if (raw.size === 0) return null;

  const str = (k: string): string | null => {
    const v = raw.get(k);
    return v === undefined || v === "" ? null : v;
  };
  // 숫자로 읽히지 않으면 0 이 아니라 null 이다. "GPU 없음"과 "모르겠음"은 다른 말이고,
  // 뭉개면 GPU 템플릿이 CPU 전용으로 보이게 된다.
  const gpuRaw = str("gpu");
  const gpuNum = gpuRaw === null ? null : Number(gpuRaw);
  const gpu = gpuNum !== null && Number.isFinite(gpuNum) ? gpuNum : null;

  return {
    cpuRequest: str("cpu_request"),
    cpuLimit: str("cpu_limit"),
    memoryRequest: str("memory_request"),
    memoryLimit: str("memory_limit"),
    disk: str("disk"),
    dataDisk: str("data_disk"),
    gpu,
    gpuClass: str("gpu_class"),
  };
}

export interface SpecRow { label: string; value: string }

// 여기 표는 **표시 이름**일 뿐이고, 모르는 클래스는 원문을 그대로 보여준다.
const GPU_CLASS_LABEL: Record<string, string> = {
  "mig-24g": "MIG 24GB",
  "a5000-24g": "A5000 24GB",
  "rtx5080-16g": "RTX 5080 16GB",
};

// parseCpu/parseMemory 는 해석 실패를 0 으로 떨어뜨린다(수집이 멈추면 안 되므로).
// 여기서는 그 0 을 그대로 쓰면 "0 코어"라는 거짓말이 되므로, 해석이 안 되면 원문을 보여준다.
function fmtCpu(q: string | null): string {
  if (q === null) return "—";
  const n = parseCpu(q);
  return n > 0 ? formatCores(n) : q;
}

function fmtMem(q: string | null): string {
  if (q === null) return "—";
  const n = parseMemory(q);
  return n > 0 ? formatBytes(n) : q;
}

function fmtGpu(gpu: number | null, gpuClass: string | null): string {
  if (gpu === null) return "—";
  if (gpu === 0) return "없음";
  const label = gpuClass === null ? "" : (GPU_CLASS_LABEL[gpuClass] ?? gpuClass);
  return label ? `${label} × ${gpu}` : `× ${gpu}`;
}

export function specRows(spec: TemplateSpec | null): SpecRow[] | null {
  if (spec === null) return null;
  // 데이터 디스크가 없으면 행 하나에 "디스크" 라고만 쓴다 — 마운트가 하나뿐이라 구분할 것이
  // 없고, 굳이 "홈" 이라고 부르면 어딘가에 다른 디스크가 있다는 오해를 준다.
  // 있으면 둘로 나눈다. 매체와 내구성이 다르므로(홈=노드 로컬, 데이터=RAID1) 사용자가
  // 무엇을 어디에 둘지 판단하려면 이 구분이 화면에 보여야 한다.
  const disk: SpecRow[] =
    spec.dataDisk === null
      ? [{ label: "디스크", value: fmtMem(spec.disk) }]
      : [
          { label: "홈 디스크", value: fmtMem(spec.disk) },
          { label: "데이터 디스크", value: fmtMem(spec.dataDisk) },
        ];
  return [
    { label: "CPU", value: `${fmtCpu(spec.cpuRequest)} – ${fmtCpu(spec.cpuLimit)} 코어` },
    { label: "메모리", value: `${fmtMem(spec.memoryRequest)} – ${fmtMem(spec.memoryLimit)}` },
    ...disk,
    { label: "GPU", value: fmtGpu(spec.gpu, spec.gpuClass) },
  ];
}

// 좁은 화면에서 고르지 않은 템플릿 카드에 한 줄로 쓰는 요약. 템플릿끼리 갈리는 것은 크기와 GPU 라서
// 상한(limit)만 적고 "최대" 를 붙인다 — 보장값처럼 읽히면 안 된다. 전체 스펙은 고른 카드가 펼쳐 보인다.
export function specSummary(spec: TemplateSpec | null): string | null {
  if (spec === null) return null;
  const gpu = spec.gpu === 0 ? "GPU 없음" : fmtGpu(spec.gpu, spec.gpuClass);
  return `최대 ${fmtCpu(spec.cpuLimit)}코어 · ${fmtMem(spec.memoryLimit)} · ${gpu}`;
}
