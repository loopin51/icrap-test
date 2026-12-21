import { describe, it, expect } from "vitest";
import { parseTemplateSpec, specRows, specSummary } from "@/lib/template-spec";
import type { CoderTemplateResource, TemplateSpec } from "@/lib/template-spec";

const items = (o: Record<string, string>) =>
  Object.entries(o).map(([key, value]) => ({ key, value, sensitive: false }));

const full = {
  "lab.spec.cpu_request": "500m",
  "lab.spec.cpu_limit": "2",
  "lab.spec.memory_request": "1Gi",
  "lab.spec.memory_limit": "4Gi",
  "lab.spec.disk": "20Gi",
  "lab.spec.gpu": "0",
};

const res = (metadata: Record<string, string>, transition = "start"): CoderTemplateResource =>
  ({ type: "kubernetes_persistent_volume_claim", name: "home", workspace_transition: transition, metadata: items(metadata) });

describe("parseTemplateSpec", () => {
  it("메타데이터를 스펙으로 읽는다", () => {
    expect(parseTemplateSpec([res(full)])).toEqual({
      cpuRequest: "500m", cpuLimit: "2",
      memoryRequest: "1Gi", memoryLimit: "4Gi",
      disk: "20Gi", dataDisk: null, gpu: 0, gpuClass: null,
    });
  });

  it("start 만 보고 stop 중복을 무시한다 — 같은 리소스가 두 전이로 두 번 온다(실측)", () => {
    const dup = [res(full), res({ ...full, "lab.spec.cpu_limit": "99" }, "stop")];
    expect(parseTemplateSpec(dup)?.cpuLimit).toBe("2");
  });

  it("lab.spec.* 키가 하나도 없으면 null 을 준다 — 0 으로 채우지 않는다", () => {
    expect(parseTemplateSpec([res({ "coder.owner": "alice" })])).toBeNull();
    expect(parseTemplateSpec([])).toBeNull();
    expect(parseTemplateSpec([{ type: "kubernetes_pod", name: "main", workspace_transition: "start" }])).toBeNull();
  });

  it("일부 키만 있으면 그 필드만 null 이다", () => {
    const s = parseTemplateSpec([res({ "lab.spec.cpu_limit": "2" })]);
    expect(s).toEqual({
      cpuRequest: null, cpuLimit: "2",
      memoryRequest: null, memoryLimit: null,
      disk: null, dataDisk: null, gpu: null, gpuClass: null,
    });
  });

  it("data_disk 는 선언한 템플릿만 값을 갖는다 — 없는 것이 정상이다", () => {
    expect(parseTemplateSpec([res({ "lab.spec.data_disk": "100Gi" })])?.dataDisk).toBe("100Gi");
    expect(parseTemplateSpec([res({ "lab.spec.disk": "20Gi" })])?.dataDisk).toBeNull();
  });

  it("gpu 가 숫자가 아니면 0 이 아니라 null 이다 — '없음'과 '모르겠음'은 다르다", () => {
    expect(parseTemplateSpec([res({ "lab.spec.gpu": "많음" })])?.gpu).toBeNull();
    expect(parseTemplateSpec([res({ "lab.spec.gpu": "" })])?.gpu).toBeNull();
    expect(parseTemplateSpec([res({ "lab.spec.gpu": "1" })])?.gpu).toBe(1);
  });

  it("gpu_class 를 함께 읽는다", () => {
    const s = parseTemplateSpec([res({ "lab.spec.gpu": "1", "lab.spec.gpu_class": "mig-24g" })]);
    expect(s?.gpu).toBe(1);
    expect(s?.gpuClass).toBe("mig-24g");
  });

  it("여러 리소스에 흩어져 있어도 합쳐 읽는다", () => {
    const spread = [
      res({ "lab.spec.cpu_limit": "2" }),
      { type: "kubernetes_pod", name: "main", workspace_transition: "start", metadata: items({ "lab.spec.disk": "20Gi" }) },
    ];
    const s = parseTemplateSpec(spread);
    expect(s?.cpuLimit).toBe("2");
    expect(s?.disk).toBe("20Gi");
  });

  it("lab.spec. 접두사가 아닌 키는 조용히 무시한다", () => {
    // "lab.gpu_class" 는 느슨한 "lab." 접두사 검사라면 "gpu_class" 로 잘려 gpuClass 에
    // 잘못 읽힌다 — 정확히 "lab.spec." 접두사를 요구하는지 이 키로 판별한다.
    const s = parseTemplateSpec([res({ ...full, "lab.gpu/class": "mig-24g", "lab.gpu_class": "sneaky", "random": "x" })]);
    expect(s?.gpuClass).toBeNull();
  });
});

const spec = (o: Partial<TemplateSpec> = {}): TemplateSpec => ({
  cpuRequest: "500m", cpuLimit: "2",
  memoryRequest: "1Gi", memoryLimit: "4Gi",
  disk: "20Gi", dataDisk: null, gpu: 0, gpuClass: null, ...o,
});

describe("specRows", () => {
  it("데이터 디스크가 없으면 행 하나에 '디스크' 라고만 쓴다 — cpu-devbox 는 마운트가 하나뿐이다", () => {
    const labels = specRows(spec())?.map((r) => r.label);
    expect(labels).toEqual(["CPU", "메모리", "디스크", "GPU"]);
  });

  it("데이터 디스크가 있으면 홈과 나눠 보여준다 — 매체와 내구성이 달라 사용자가 구분해야 한다", () => {
    const rows = specRows(spec({ disk: "50Gi", dataDisk: "100Gi", gpu: 1, gpuClass: "rtx5080-16g" }));
    expect(rows).toEqual([
      { label: "CPU", value: "0.5 – 2 코어" },
      { label: "메모리", value: "1 GiB – 4 GiB" },
      { label: "홈 디스크", value: "50 GiB" },
      { label: "데이터 디스크", value: "100 GiB" },
      { label: "GPU", value: "RTX 5080 16GB × 1" },
    ]);
  });

  it("cpu-devbox 실제 값을 사람이 읽는 행으로 만든다", () => {
    expect(specRows(spec())).toEqual([
      { label: "CPU", value: "0.5 – 2 코어" },
      { label: "메모리", value: "1 GiB – 4 GiB" },
      { label: "디스크", value: "20 GiB" },
      { label: "GPU", value: "없음" },
    ]);
  });

  it("gpu-a5000 실제 값을 행으로 만든다 — /data 가 없어 디스크는 한 행이다", () => {
    const rows = specRows(spec({
      cpuRequest: "8", cpuLimit: "16", memoryRequest: "32Gi", memoryLimit: "60Gi",
      disk: "250Gi", gpu: 1, gpuClass: "a5000-24g",
    }));
    expect(rows).toEqual([
      { label: "CPU", value: "8 – 16 코어" },
      { label: "메모리", value: "32 GiB – 60 GiB" },
      { label: "디스크", value: "250 GiB" },
      { label: "GPU", value: "A5000 24GB × 1" },
    ]);
  });

  it("스펙이 없으면 null 이다 — 화면이 '스펙 정보 없음'을 띄우게", () => {
    expect(specRows(null)).toBeNull();
  });

  it("빠진 값은 — 로 둔다. 추측하지 않는다", () => {
    const rows = specRows(spec({ cpuRequest: null, memoryLimit: null, disk: null, gpu: null }));
    expect(rows).toEqual([
      { label: "CPU", value: "— – 2 코어" },
      { label: "메모리", value: "1 GiB – —" },
      { label: "디스크", value: "—" },
      { label: "GPU", value: "—" },
    ]);
  });

  it("해석할 수 없는 수량은 원문 그대로 보여준다 — 0 이라고 우기지 않는다", () => {
    const rows = specRows(spec({ cpuLimit: "많이", memoryLimit: "왕창" }));
    expect(rows?.[0].value).toBe("0.5 – 많이 코어");
    expect(rows?.[1].value).toBe("1 GiB – 왕창");
  });

  it("모르는 gpu_class 는 원문을 쓴다 — 새 어휘를 지어내지 않는다", () => {
    expect(specRows(spec({ gpu: 2, gpuClass: "h100-80g" }))?.[3].value).toBe("h100-80g × 2");
    expect(specRows(spec({ gpu: 1, gpuClass: "a5000-24g" }))?.[3].value).toBe("A5000 24GB × 1");
    expect(specRows(spec({ gpu: 2, gpuClass: "rtx5080-16g" }))?.[3].value).toBe("RTX 5080 16GB × 2");
    expect(specRows(spec({ gpu: 1, gpuClass: null }))?.[3].value).toBe("× 1");
  });
});

describe("specSummary", () => {
  it("상한만 '최대' 를 붙여 한 줄로 적는다 — GPU 가 없으면 'GPU 없음'", () => {
    expect(specSummary(spec())).toBe("최대 2코어 · 4 GiB · GPU 없음");
  });

  it("GPU 템플릿은 클래스와 장수를 적는다", () => {
    expect(specSummary(spec({ cpuLimit: "16", memoryLimit: "60Gi", gpu: 1, gpuClass: "a5000-24g" }))).toBe("최대 16코어 · 60 GiB · A5000 24GB × 1");
  });

  it("빠진 값은 — 로 두고, 스펙이 없으면 null 이다", () => {
    expect(specSummary(spec({ cpuLimit: null, gpu: null }))).toBe("최대 —코어 · 4 GiB · —");
    expect(specSummary(null)).toBeNull();
  });
});
