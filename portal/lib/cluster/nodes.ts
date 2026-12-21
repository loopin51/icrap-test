import { parseCpu, parseMemory, parseCount } from "@/lib/k8s/quantity";
import type { NodeView } from "./types";

interface RawList<T> { items?: T[] }
interface RawNode {
  metadata?: { name?: string; labels?: Record<string, string> };
  status?: { allocatable?: Record<string, string>; conditions?: Array<{ type?: string; status?: string; lastTransitionTime?: string }> };
}
interface RawPod { spec?: { nodeName?: string; priority?: number; containers?: Array<{ resources?: { requests?: Record<string, string> } }> }; status?: { phase?: string } }
interface RawMetric { metadata?: { name?: string }; usage?: Record<string, string> }

// 이미 끝난 파드는 스케줄러가 자원을 회수한 상태다 — 요청량에 남기면 여유가 실제보다 적어 보인다.
const TERMINAL = new Set(["Succeeded", "Failed"]);

// ⚠️ 의도적 비대칭: 여기(노드 집계)는 인프라 파드까지 포함해 "모든" 파드를 합산하고,
// consumers.ts(점유 목록)는 사용자 작업만 보여준다. 인프라 파드도 실제로 자원을 차지하므로
// 노드 집계에서 빼면 여유 자원을 실제보다 크게 보여주는 오류가 난다 — 이 화면이 막으려는
// 바로 그 오류다. 두 파일을 "통일"하려 하지 말 것.

export function aggregateNodes(nodesRaw: unknown, podsRaw: unknown, metricsRaw: unknown | null): NodeView[] {
  const nodes = (nodesRaw as RawList<RawNode>)?.items ?? [];
  const pods = ((podsRaw as RawList<RawPod>)?.items ?? []).filter((p) => !TERMINAL.has(p.status?.phase ?? ""));
  const metrics = (metricsRaw as RawList<RawMetric> | null)?.items ?? null;

  const views = nodes.map((node): NodeView => {
    const name = node.metadata?.name ?? "(이름 없음)";
    const alloc = node.status?.allocatable ?? {};
    const mine = pods.filter((p) => p.spec?.nodeName === name);

    let cpuReq = 0, memReq = 0, gpuReq = 0;
    for (const pod of mine) {
      for (const c of pod.spec?.containers ?? []) {
        const r = c.resources?.requests ?? {};
        cpuReq += parseCpu(r.cpu ?? "");
        memReq += parseMemory(r.memory ?? "");
        const g = parseCount(r["nvidia.com/gpu"]);
        gpuReq += g;
      }
    }

    const usage = metrics?.find((m) => m.metadata?.name === name)?.usage;
    const rawGpuClass = node.metadata?.labels?.["lab.gpu/class"] ?? null;
    // Unknown 은 "kubelet 소식이 끊겼다" 는 뜻이라 False 와 함께 끊김으로 본다(알림 감지기 detectors/nodes.ts 와 같은 판정).
    const readyCond = node.status?.conditions?.find((c) => c.type === "Ready");
    return {
      name,
      // "none" 은 라벨이 없는 게 아니라 "GPU 없음"을 명시하는 값이다. 그대로 두면 배지에
      // 문자 그대로 "none" 이 찍힌다(실측: 컨트롤플레인 노드). 부재와 함께 null 로 합친다.
      gpuClass: rawGpuClass === "none" ? null : rawGpuClass,
      cpu: { allocatable: parseCpu(alloc.cpu ?? ""), requested: cpuReq, used: usage ? parseCpu(usage.cpu ?? "") : null },
      memory: { allocatable: parseMemory(alloc.memory ?? ""), requested: memReq, used: usage ? parseMemory(usage.memory ?? "") : null },
      gpu: { allocatable: parseCount(alloc["nvidia.com/gpu"]), requested: gpuReq },
      ready: readyCond ? readyCond.status === "True" : null,
      readySince: readyCond?.lastTransitionTime ?? null,
      managementPlane: node.metadata?.labels?.["node-role.kubernetes.io/control-plane"] !== undefined,
    };
  });
  // 관리 서버는 맨 뒤로 보낸다 — 연구원이 먼저 보는 것은 쓸 수 있는 노드다. sort 는 안정 정렬이라 나머지 순서는 그대로다.
  return views.sort((a, b) => Number(a.managementPlane) - Number(b.managementPlane));
}
