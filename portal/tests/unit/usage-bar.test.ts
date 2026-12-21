import { describe, it, expect } from "vitest";
import { formatCores, formatBytes, percent } from "@/lib/cluster/format";

describe("formatCores", () => {
  it("소수점 한 자리까지", () => {
    expect(formatCores(0.75)).toBe("0.8");
    expect(formatCores(8)).toBe("8");
  });
});

describe("formatBytes", () => {
  it("사람이 읽는 단위로", () => {
    expect(formatBytes(1024 ** 3)).toBe("1 GiB");
    expect(formatBytes(1.5 * 1024 ** 3)).toBe("1.5 GiB");
    expect(formatBytes(512 * 1024 ** 2)).toBe("512 MiB");
  });
  it("0 도 표시한다", () => {
    expect(formatBytes(0)).toBe("0 B");
  });
});

describe("percent", () => {
  it("비율을 0~100 으로 자른다 — 막대가 컨테이너를 넘치면 안 된다", () => {
    expect(percent(2, 8)).toBe(25);
    expect(percent(10, 8)).toBe(100);
    expect(percent(1, 0)).toBe(0);      // 0 나누기 방어
  });
});
