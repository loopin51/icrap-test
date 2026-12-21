import { describe, it, expect } from "vitest";
import { JOB_IMAGES, DEFAULT_IMAGE_ID, findImage, imagesFor } from "@/lib/jobs/images";
import { GPU_SHARE, CPU_ONLY_SHARE, planResources } from "@/lib/jobs/profiles";
import { summarizeGpuClasses, allowedGpuClasses, maxGpus } from "@/lib/jobs/gpu-classes";

const node = (name: string, cls: string | undefined, gpus: string | undefined, unschedulable = false) => ({
  metadata: { name, labels: cls ? { "lab.gpu/class": cls } : {} },
  spec: unschedulable ? { unschedulable: true } : {},
  status: { allocatable: gpus ? { "nvidia.com/gpu": gpus } : {} },
});

describe("이미지 카탈로그", () => {
  it("기본 이미지는 카탈로그에 있고 모든 GPU 클래스에서 돈다", () => {
    const img = findImage(DEFAULT_IMAGE_ID);
    expect(img).not.toBeNull();
    // 복사 후 정렬한다 — 카탈로그 배열을 제자리 정렬하면 다른 테스트가 바뀐 순서를 본다.
    expect([...img!.gpuClasses].sort()).toEqual(["a5000-24g", "mig-24g", "rtx5080-16g"]);
  });

  it("id 는 유일하고 태그가 고정돼 있다(:latest 금지)", () => {
    expect(new Set(JOB_IMAGES.map((i) => i.id)).size).toBe(JOB_IMAGES.length);
    for (const i of JOB_IMAGES) {
      expect(i.image).toMatch(/:[^:]+$/);
      expect(i.image.endsWith(":latest")).toBe(false);
    }
  });

  it("worker-gpu-b 드라이버(580, CUDA 13.0 까지)에서 안 도는 cuda13.2·12.6 이미지를 넣지 않는다", () => {
    for (const i of JOB_IMAGES) expect(i.image).not.toMatch(/cuda13\.2|cuda12\.6/);
  });

  it("GPU 잡에는 허용 클래스와 겹치는 이미지만, CPU 잡에는 전부", () => {
    expect(imagesFor(1, ["rtx5080-16g"]).every((i) => i.gpuClasses.includes("rtx5080-16g"))).toBe(true);
    expect(imagesFor(1, ["rtx5080-16g"]).some((i) => i.gpuClasses.length === 0)).toBe(false);
    expect(imagesFor(0, [])).toHaveLength(JOB_IMAGES.length);
  });

  it("없는 id 는 null", () => {
    expect(findImage("nope")).toBeNull();
  });
});

describe("자원 몫", () => {
  it("rtx5080-16g 몫 × 2장이 worker-gpu-b allocatable(24코어·62GiB, 2026-09-14 실측) 안에 든다", () => {
    expect(GPU_SHARE["rtx5080-16g"].cpu * 2).toBeLessThanOrEqual(24);
    expect(GPU_SHARE["rtx5080-16g"].memoryGi * 2).toBeLessThanOrEqual(62);
  });

  it("GPU 잡: 몫 × 장수를 requests 로, memory·gpu 를 limits 로 준다. CPU limit 은 없다", () => {
    const p = planResources(2, ["rtx5080-16g"]);
    expect(p.requests).toEqual({ cpu: "18", memory: "48Gi", "nvidia.com/gpu": "2", "ephemeral-storage": "200Gi" });
    expect(p.limits).toEqual({ memory: "48Gi", "nvidia.com/gpu": "2", "ephemeral-storage": "200Gi" });
    expect(p.shmSizeLimit).toBe("24576Mi");
  });

  it("5080 몫은 예약 뒤 phy 에 남는 18.2코어 안에 들어간다(2장 = 18코어)", () => {
    expect(GPU_SHARE["rtx5080-16g"].cpu).toBe(9);
    expect(Number(planResources(2, ["rtx5080-16g"]).requests.cpu)).toBeLessThanOrEqual(18);
  });

  it("허용 클래스가 여럿이면 가장 작은 몫을 쓴다 — 어느 클래스에 배정돼도 노드에 들어가야 한다", () => {
    const p = planResources(1, ["rtx5080-16g", "a5000-24g"]);
    expect(p.requests.cpu).toBe(String(Math.min(GPU_SHARE["rtx5080-16g"].cpu, GPU_SHARE["a5000-24g"].cpu)));
    expect(p.requests.memory).toBe(`${Math.min(GPU_SHARE["rtx5080-16g"].memoryGi, GPU_SHARE["a5000-24g"].memoryGi)}Gi`);
  });

  it("CPU 잡은 고정 몫이고 GPU 자원을 요청하지 않는다", () => {
    const p = planResources(0, []);
    expect(p.requests).toEqual({ cpu: String(CPU_ONLY_SHARE.cpu), memory: `${CPU_ONLY_SHARE.memoryGi}Gi`, "ephemeral-storage": "200Gi" });
    expect(p.limits).toEqual({ memory: `${CPU_ONLY_SHARE.memoryGi}Gi`, "ephemeral-storage": "200Gi" });
  });

  it("GPU 잡인데 허용 클래스가 비면 던진다 — 조용히 CPU 몫으로 떨어지면 안 된다", () => {
    expect(() => planResources(1, [])).toThrow();
  });
});

describe("GPU 클래스 계산", () => {
  const nodes = {
    items: [
      node("lab-host", "none", undefined),
      node("worker-gpu-b", "rtx5080-16g", "2", true),
      node("ws2", "a5000-24g", "1"),
      node("ws3", "a5000-24g", "1"),
      node("weird", "unknown-class", "4"),
    ],
  };

  it("클래스별 노드 수·노드당 최대 장수·cordon 수를 센다. taxonomy 밖 값과 none 은 제외", () => {
    expect(summarizeGpuClasses(nodes)).toEqual([
      { gpuClass: "rtx5080-16g", nodes: 1, maxGpusPerNode: 2, cordonedNodes: 1 },
      { gpuClass: "a5000-24g", nodes: 2, maxGpusPerNode: 1, cordonedNodes: 0 },
    ]);
  });

  it("노드가 없는 클래스(mig-24g)는 허용 목록에 절대 들어가지 않는다", () => {
    expect(allowedGpuClasses(summarizeGpuClasses(nodes), 1, "any")).toEqual(["rtx5080-16g", "a5000-24g"]);
  });

  it("cordon 된 노드도 센다 — 잡은 줄을 서는 것이 맞다", () => {
    expect(allowedGpuClasses(summarizeGpuClasses(nodes), 2, "any")).toEqual(["rtx5080-16g"]);
  });

  it("VRAM 24g 이면 16g 클래스를 뺀다", () => {
    expect(allowedGpuClasses(summarizeGpuClasses(nodes), 1, "24g")).toEqual(["a5000-24g"]);
  });

  it("노드 1대가 감당 못 하는 장수면 빈 목록", () => {
    expect(allowedGpuClasses(summarizeGpuClasses(nodes), 3, "any")).toEqual([]);
  });

  it("maxGpus 는 VRAM 조건을 만족하는 클래스의 노드당 최대 장수", () => {
    const infos = summarizeGpuClasses(nodes);
    expect(maxGpus(infos, "any")).toBe(2);
    expect(maxGpus(infos, "24g")).toBe(1);
    expect(maxGpus([], "any")).toBe(0);
  });
});
