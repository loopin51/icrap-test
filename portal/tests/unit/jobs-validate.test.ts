import { describe, it, expect } from "vitest";
import { parseJobInput, parseAdminExtras, isDnsLabel } from "@/lib/jobs/validate";
import { DEFAULT_IMAGE_ID } from "@/lib/jobs/images";

const base = { name: "resnet-sweep", repo: "https://github.com/pytorch/examples", command: "python train.py" };

describe("parseJobInput", () => {
  it("필수 세 개만 주면 나머지는 기본값", () => {
    const r = parseJobInput(base);
    expect(r).toEqual({
      ok: true,
      input: { ...base, ref: null, gpus: 1, imageId: DEFAULT_IMAGE_ID, vram: "any" },
    });
  });

  it("없앤 installRequirements: false 는 받아서 버리고 true 는 거부한다(예전 API 클라이언트)", () => {
    const off = parseJobInput({ ...base, installRequirements: false });
    expect(off.ok && "installRequirements" in off.input).toBe(false);
    const on = parseJobInput({ ...base, installRequirements: true });
    expect(on.ok).toBe(false);
    if (!on.ok) expect(on.error).toMatch(/^installRequirements: .*uv/);
  });

  it.each([
    ["대문자 이름", { ...base, name: "ResNet" }],
    ["하이픈으로 끝나는 이름", { ...base, name: "abc-" }],
    ["40자 초과 이름", { ...base, name: "a".repeat(41) }],
    ["ssh 저장소", { ...base, repo: "ssh://git@github.com/x/y" }],
    ["git@ 저장소", { ...base, repo: "git@github.com:x/y.git" }],
    ["file 저장소", { ...base, repo: "file:///etc" }],
    ["http 저장소", { ...base, repo: "http://github.com/x/y" }],
    ["자격증명이 든 URL", { ...base, repo: "https://user:pw@github.com/x/y" }],
    ["옵션처럼 보이는 ref", { ...base, ref: "--upload-pack=touch /tmp/x" }],
    ["공백이 든 ref", { ...base, ref: "main branch" }],
    ["빈 명령", { ...base, command: "   \n " }],
    ["4000자 초과 명령", { ...base, command: "x".repeat(4001) }],
    ["음수 GPU", { ...base, gpus: -1 }],
    ["소수 GPU", { ...base, gpus: 1.5 }],
    ["카탈로그 밖 이미지", { ...base, imageId: "ubuntu:latest" }],
    ["모르는 VRAM", { ...base, vram: "48g" }],
  ])("%s 는 거부한다", (_label, body) => {
    expect(parseJobInput(body).ok).toBe(false);
  });

  it("브랜치·태그·SHA ref 를 받는다", () => {
    for (const ref of ["main", "v1.2.0", "feature/x", "a1b2c3d4e5f6"]) {
      expect(parseJobInput({ ...base, ref })).toMatchObject({ ok: true, input: { ref } });
    }
  });

  it("빈 ref 는 null(기본 브랜치)", () => {
    expect(parseJobInput({ ...base, ref: "" })).toMatchObject({ ok: true, input: { ref: null } });
  });

  it("명령의 따옴표·줄바꿈·$() 는 그대로 보존한다 — 격리는 매니페스트가 한다", () => {
    const command = `python train.py --name "a b"\necho $(date)`;
    expect(parseJobInput({ ...base, command })).toMatchObject({ ok: true, input: { command } });
  });

  it("본문이 객체가 아니면 거부", () => {
    expect(parseJobInput(null).ok).toBe(false);
    expect(parseJobInput("x").ok).toBe(false);
  });
});

describe("parseAdminExtras", () => {
  it("기본값은 low·72시간", () => {
    expect(parseAdminExtras({})).toEqual({ ok: true, priority: "low", maxRuntimeHours: 72 });
  });
  it("high·168 까지 받는다", () => {
    expect(parseAdminExtras({ priority: "high", maxRuntimeHours: 168 })).toEqual({ ok: true, priority: "high", maxRuntimeHours: 168 });
  });
  it("범위 밖은 거부", () => {
    expect(parseAdminExtras({ maxRuntimeHours: 0 }).ok).toBe(false);
    expect(parseAdminExtras({ maxRuntimeHours: 169 }).ok).toBe(false);
    expect(parseAdminExtras({ priority: "urgent" }).ok).toBe(false);
  });
});

describe("isDnsLabel", () => {
  it("k8s 이름 규칙만 통과한다 — 경로 조작 방지", () => {
    expect(isDnsLabel("team-a")).toBe(true);
    expect(isDnsLabel("resnet-sweep-a1b2c")).toBe(true);
    expect(isDnsLabel("../secrets")).toBe(false);
    expect(isDnsLabel("a/b")).toBe(false);
    expect(isDnsLabel("A")).toBe(false);
    expect(isDnsLabel("")).toBe(false);
  });
});
