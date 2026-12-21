import { parseCount } from "@/lib/k8s/quantity";
import { isPrivateNode } from "@/lib/k8s/private-nodes";
import { ALL_GPU_CLASSES, type GpuClass, type GpuClassInfo, type VramNeed } from "./types";

export const NODES_PATH = "/api/v1/nodes?resourceVersion=0";

interface RawNode {
  metadata?: { name?: string; labels?: Record<string, string> };
  spec?: { unschedulable?: boolean };
  status?: { allocatable?: Record<string, string> };
}

// 노드가 0대인 클래스는 결과에 넣지 않는다. Kueue 는 flavor 에 노드가 있는지 보지 않고 쿼터만
// 보고 admit 하므로, 노드 없는 클래스를 허용하면 잡이 영구 Pending 이 된다(tests/kueue-job-gpu.yaml 실측).
// cordon 된 노드는 센다 — cordon 은 일시적이라 잡이 줄을 서는 게 맞다. 대신 수를 따로 알려 경고한다.
export function summarizeGpuClasses(nodesRaw: unknown): GpuClassInfo[] {
  // 개인 노드는 포털이 할당하지 않는다 — 클래스 라벨이 있어도 세지 않는다.
  const items = ((nodesRaw as { items?: RawNode[] } | null)?.items ?? []).filter((n) => !isPrivateNode(n));
  const out: GpuClassInfo[] = [];
  for (const gpuClass of ALL_GPU_CLASSES) {
    const mine = items.filter((n) => n.metadata?.labels?.["lab.gpu/class"] === gpuClass);
    if (mine.length === 0) continue;
    out.push({
      gpuClass,
      nodes: mine.length,
      maxGpusPerNode: Math.max(...mine.map((n) => parseCount(n.status?.allocatable?.["nvidia.com/gpu"]))),
      cordonedNodes: mine.filter((n) => n.spec?.unschedulable === true).length,
    });
  }
  return out;
}

// VRAM 은 클래스 이름의 용량 표기로 판정한다 — taxonomy 가 용량을 이름에 넣도록 정해져 있다.
function meetsVram(c: GpuClass, vram: VramNeed): boolean {
  return vram === "any" || !c.endsWith("-16g");
}

export function allowedGpuClasses(infos: GpuClassInfo[], gpus: number, vram: VramNeed): GpuClass[] {
  // 한 파드는 노드를 넘지 못한다 — 노드 1대가 요청 장수를 감당해야 한다.
  return infos.filter((i) => i.nodes > 0 && meetsVram(i.gpuClass, vram) && i.maxGpusPerNode >= gpus).map((i) => i.gpuClass);
}

export function maxGpus(infos: GpuClassInfo[], vram: VramNeed): number {
  const fit = infos.filter((i) => i.nodes > 0 && meetsVram(i.gpuClass, vram));
  return fit.length === 0 ? 0 : Math.max(...fit.map((i) => i.maxGpusPerNode));
}
