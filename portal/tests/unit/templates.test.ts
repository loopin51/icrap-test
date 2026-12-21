import { describe, it, expect, vi } from "vitest";
import { listTemplateOptions } from "@/lib/workspaces";

const ENV_PARAM = {
  name: "environment", default_value: "ai",
  options: [
    { name: "AI 연구", value: "ai", description: "conda" },
    { name: "CFD (OpenFOAM v2512)", value: "cfd", description: "OpenFOAM" },
  ],
};
const ENVS = { defaultValue: "ai", choices: [
  { value: "ai", label: "AI 연구", description: "conda" },
  { value: "cfd", label: "CFD (OpenFOAM v2512)", description: "OpenFOAM" },
] };

const coder = (over: Record<string, unknown> = {}) => ({
  getMe: vi.fn(async () => ({ id: "u1", username: "alice", organization_ids: ["org1"] })),
  listTemplates: vi.fn(async () => [
    { id: "t1", name: "cpu-devbox", display_name: "CPU Devbox", active_version_id: "v1" },
    { id: "t2", name: "gpu", display_name: "", active_version_id: "v2" },
  ]),
  listTemplateVersionResources: vi.fn(async (v: string) => v === "v1" ? [{
    type: "kubernetes_persistent_volume_claim", name: "home", workspace_transition: "start",
    metadata: [{ key: "lab.spec.cpu_limit", value: "2", sensitive: false }],
  }] : []),
  listTemplateVersionParameters: vi.fn(async (v: string) => v === "v1" ? [ENV_PARAM] : []),
  ...over,
}) as any;

describe("listTemplateOptions", () => {
  it("maps Coder templates to options via the user's first org", async () => {
    const c = coder();
    const opts = await listTemplateOptions(c);
    expect(c.listTemplates).toHaveBeenCalledWith("org1");
    expect(opts).toEqual([
      { id: "t1", name: "cpu-devbox", displayName: "CPU Devbox", spec: { cpuRequest: null, cpuLimit: "2", memoryRequest: null, memoryLimit: null, disk: null, dataDisk: null, gpu: null, gpuClass: null }, environments: ENVS },
      { id: "t2", name: "gpu", displayName: "", spec: null, environments: null },
    ]);
  });

  it("throws when the Coder user has no organization", async () => {
    const c = coder({ getMe: vi.fn(async () => ({ id: "u1", username: "alice", organization_ids: [] })) });
    await expect(listTemplateOptions(c)).rejects.toThrow(/organization/i);
  });
});

describe("listTemplateOptions — 스펙 결합", () => {
  it("템플릿마다 active_version_id 로 스펙을 읽어 붙인다", async () => {
    const c = coder();
    const opts = await listTemplateOptions(c);
    expect(c.listTemplateVersionResources).toHaveBeenCalledWith("v1");
    expect(opts[0].spec?.cpuLimit).toBe("2");
  });

  it("메타데이터가 없는 템플릿은 spec 이 null 이다", async () => {
    const opts = await listTemplateOptions(coder());
    expect(opts[1].spec).toBeNull();
  });

  it("스펙 조회가 실패해도 목록은 살아남는다 — 스펙 때문에 워크스페이스를 못 켜면 안 된다", async () => {
    const c = coder({
      listTemplateVersionResources: vi.fn(async () => { throw new Error("boom"); }),
    });
    const opts = await listTemplateOptions(c);
    expect(opts).toHaveLength(2);
    expect(opts[0].spec).toBeNull();
    expect(opts[0].name).toBe("cpu-devbox");
  });

  it("한 템플릿의 조회 실패가 다른 템플릿의 성공한 스펙을 지우지 않는다 — 항목별로 격리된다", async () => {
    const c = coder({
      listTemplateVersionResources: vi.fn(async (v: string) => {
        if (v === "v1") return [{
          type: "kubernetes_persistent_volume_claim", name: "home", workspace_transition: "start",
          metadata: [{ key: "lab.spec.cpu_limit", value: "2", sensitive: false }],
        }];
        throw new Error("boom");
      }),
    });
    const opts = await listTemplateOptions(c);
    expect(opts).toHaveLength(2);
    expect(opts[0].spec?.cpuLimit).toBe("2");
    expect(opts[1].spec).toBeNull();
  });
});

describe("listTemplateOptions — 환경 결합", () => {
  it("템플릿마다 active_version_id 로 환경 파라미터를 읽어 붙인다", async () => {
    const c = coder();
    const opts = await listTemplateOptions(c);
    expect(c.listTemplateVersionParameters).toHaveBeenCalledWith("v1");
    expect(opts[0].environments).toEqual(ENVS);
  });

  it("환경 조회가 실패해도 목록과 스펙은 산다 — 선택지 없이 기본값으로 만든다", async () => {
    const opts = await listTemplateOptions(coder({ listTemplateVersionParameters: vi.fn(async () => { throw new Error("boom"); }) }));
    expect(opts).toHaveLength(2);
    expect(opts[0].environments).toBeNull();
    expect(opts[0].spec?.cpuLimit).toBe("2");
  });

  it("클라이언트에 조회 함수가 없어도(동기 throw) 목록은 산다", async () => {
    const opts = await listTemplateOptions(coder({ listTemplateVersionParameters: undefined }));
    expect(opts).toHaveLength(2);
    expect(opts[0].environments).toBeNull();
  });
});
