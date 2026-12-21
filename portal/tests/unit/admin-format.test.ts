import { describe, it, expect } from "vitest";
import { formatIdle, formatCoresExact, formatGiB } from "@/lib/admin/format";

const now = new Date("2026-09-09T12:00:00Z");

describe("formatIdle", () => {
  it("한 시간 미만은 분으로 쓴다", () => {
    expect(formatIdle("2026-09-09T11:30:00Z", now)).toBe("30분 전");
  });
  it("하루 미만은 시간으로 쓴다", () => {
    expect(formatIdle("2026-09-09T02:00:00Z", now)).toBe("10시간 전");
  });
  it("하루 이상은 일로 쓴다", () => {
    expect(formatIdle("2026-09-02T12:00:00Z", now)).toBe("7일 전");
  });
  it("미래 시각은 방금으로 쓴다", () => {
    expect(formatIdle("2026-09-09T12:30:00Z", now)).toBe("방금");
  });
});

describe("formatCoresExact", () => {
  // 이 테스트가 이 태스크의 존재 이유다: 0.02 코어는 "논다"가 아니라 "뭔가 돈다" 는
  // 뜻이라 0 과 구분돼야 한다. lib/cluster/format.ts 의 formatCores(소수 첫째 자리)를
  // 재사용하면 0.02 가 0.0 으로 붕괴한다 — 이 테스트가 그 재사용/반올림 변경을 잡는다.
  it("0.02 코어가 0 으로 붕괴하지 않는다", () => {
    expect(formatCoresExact(0.02)).toBe("0.02 코어");
  });
  it("0 코어는 0.00 으로 그대로 보여준다(빈 칸이 아니다)", () => {
    expect(formatCoresExact(0)).toBe("0.00 코어");
  });
  it("소수 셋째 자리는 둘째 자리로 반올림한다", () => {
    expect(formatCoresExact(0.005)).toBe("0.01 코어");
  });
  it("정수부가 있어도 소수 둘째 자리까지 유지한다", () => {
    expect(formatCoresExact(1.239)).toBe("1.24 코어");
  });
});

describe("formatGiB", () => {
  it("0 바이트는 0.0 GiB 로 보여준다", () => {
    expect(formatGiB(0)).toBe("0.0 GiB");
  });
  it("정확히 1GiB 경계에서 1.0 GiB 로 나온다", () => {
    expect(formatGiB(1024 ** 3)).toBe("1.0 GiB");
  });
  it("바이트를 GiB 로 환산해 소수 첫째 자리로 보여준다", () => {
    expect(formatGiB(1.5 * 1024 ** 3)).toBe("1.5 GiB");
  });
});
