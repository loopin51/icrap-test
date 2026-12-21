import { describe, it, expect } from "vitest";
import { parseTemplateEnvironments, resolveEnvironment, isEnvironmentValue } from "@/lib/template-environment";

const param = (over: Record<string, unknown> = {}) => ({
  name: "environment", default_value: "ai",
  options: [
    { name: "AI 연구", value: "ai", description: "conda" },
    { name: "CFD (OpenFOAM v2512)", value: "cfd", description: "OpenFOAM", icon: "/emojis/1f32a.png" },
  ],
  ...over,
});

describe("parseTemplateEnvironments", () => {
  it("environment 파라미터의 선택지와 기본값을 읽는다", () => {
    expect(parseTemplateEnvironments([{ name: "home_disk_gib", default_value: "250" }, param()])).toEqual({
      defaultValue: "ai",
      choices: [
        { value: "ai", label: "AI 연구", description: "conda" },
        { value: "cfd", label: "CFD (OpenFOAM v2512)", description: "OpenFOAM" },
      ],
    });
  });

  it("파라미터가 없으면 null — 화면이 선택지를 그리지 않는다", () => {
    expect(parseTemplateEnvironments([{ name: "home_disk_gib" }])).toBeNull();
    expect(parseTemplateEnvironments([])).toBeNull();
  });

  it("선택지가 하나뿐이면 고를 것이 없으므로 null", () => {
    expect(parseTemplateEnvironments([param({ options: [{ name: "AI", value: "ai" }] })])).toBeNull();
  });

  it("모양이 틀린 값의 선택지는 버린다(라우트가 받지 않을 값을 보여 주지 않는다)", () => {
    const envs = parseTemplateEnvironments([param({ options: [
      { name: "AI", value: "ai" }, { name: "CFD", value: "cfd" }, { name: "나쁨", value: "Bad Value" },
    ] })]);
    expect(envs?.choices.map((c) => c.value)).toEqual(["ai", "cfd"]);
  });

  it("기본값이 선택지에 없으면 첫 선택지를 기본으로 한다", () => {
    expect(parseTemplateEnvironments([param({ default_value: "gone" })])?.defaultValue).toBe("ai");
  });

  it("배열이 아닌 응답은 null(던지지 않는다)", () => {
    expect(parseTemplateEnvironments({} as never)).toBeNull();
    expect(parseTemplateEnvironments([param({ options: null })])).toBeNull();
  });
});

describe("resolveEnvironment", () => {
  const envs = parseTemplateEnvironments([param()]);
  it("고른 값이 선택지에 있으면 유지한다", () => expect(resolveEnvironment(envs, "cfd")).toBe("cfd"));
  it("아직 안 골랐거나 없는 값이면 기본값", () => {
    expect(resolveEnvironment(envs, null)).toBe("ai");
    expect(resolveEnvironment(envs, "gone")).toBe("ai");
  });
  it("환경이 없는 템플릿이면 null — 요청에 값을 싣지 않는다", () => expect(resolveEnvironment(null, "cfd")).toBeNull());
});

describe("isEnvironmentValue", () => {
  it.each(["ai", "cfd", "cfd-2"])("%s 는 받는다", (v) => expect(isEnvironmentValue(v)).toBe(true));
  it.each(["", "CFD", "-x", "../x", "a b", "x".repeat(33), 1, null])("%s 는 거부한다", (v) => expect(isEnvironmentValue(v)).toBe(false));
});
