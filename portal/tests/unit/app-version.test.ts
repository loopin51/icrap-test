import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

// 화면의 버전 표기는 package.json 의 version 하나에서 나온다(next.config.mjs → ICRAP_VERSION).
describe("앱 버전", () => {
  const pkg = JSON.parse(readFileSync("package.json", "utf8"));
  const lock = JSON.parse(readFileSync("package-lock.json", "utf8"));

  it("package.json 과 package-lock.json 의 version 이 같다", () => {
    expect(lock.version).toBe(pkg.version);
    expect(lock.packages[""].version).toBe(pkg.version);
  });

  it("next.config.mjs 가 그 값을 ICRAP_VERSION 으로 넘긴다", async () => {
    // 경로를 변수로 넘겨 tsc 가 .mjs 선언 파일을 찾지 않게 한다.
    const path = "../../next.config.mjs";
    const config = (await import(/* @vite-ignore */ path)).default as { env?: Record<string, string> };
    expect(config.env?.ICRAP_VERSION).toBe(pkg.version);
  });
});
