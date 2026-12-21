import { describe, it, expect } from "vitest";
import { effectiveStatus } from "@/lib/admin/profiles";

describe("effectiveStatus", () => {
  const now = new Date("2026-09-09T12:00:00Z");

  it("프로필이 없으면 no_profile 이다", () => {
    expect(effectiveStatus({ status: null, expires_at: null }, now)).toBe("no_profile");
  });

  it("만료가 없으면 status 를 그대로 쓴다", () => {
    expect(effectiveStatus({ status: "active", expires_at: null }, now)).toBe("active");
    expect(effectiveStatus({ status: "suspended", expires_at: null }, now)).toBe("suspended");
    expect(effectiveStatus({ status: "pending", expires_at: null }, now)).toBe("pending");
  });

  // 경계: 만료 시각 1ms 전은 살아 있고, 정각과 그 이후는 죽는다.
  it("만료 직전은 active 다", () => {
    expect(effectiveStatus({ status: "active", expires_at: "2026-09-09T12:00:00.001Z" }, now)).toBe("active");
  });
  it("만료 정각은 expired 다", () => {
    expect(effectiveStatus({ status: "active", expires_at: "2026-09-09T12:00:00Z" }, now)).toBe("expired");
  });
  it("만료 이후는 expired 다", () => {
    expect(effectiveStatus({ status: "active", expires_at: "2026-09-01T00:00:00Z" }, now)).toBe("expired");
  });

  // 만료는 status 를 덮어쓰지 않는다 — 손으로 정지한 것과 기간이 지난 것은 다른 사실이다.
  it("suspended 는 만료가 지나도 suspended 로 남는다", () => {
    expect(effectiveStatus({ status: "suspended", expires_at: "2026-09-01T00:00:00Z" }, now)).toBe("suspended");
  });

  it("Date 객체도 받는다", () => {
    expect(effectiveStatus({ status: "active", expires_at: new Date("2026-09-01T00:00:00Z") }, now)).toBe("expired");
  });

  // F4: postgres 는 'yesterday'/'epoch'/'-infinity' 를 받아들이지만 JS Date 는 못 읽는다.
  // new Date(bad).getTime() 은 NaN 이고 `NaN <= now` 는 false 라, 예전 구현은 이 값들을
  // "active" 로 흘려보내 마지막 관리자 잠금 가드를 우회할 수 있었다. 닫는 쪽으로 넘어진다.
  it.each(["yesterday", "epoch", "-infinity", "not-a-date"])(
    "파싱 불가 expires_at(%s) 은 active 로 새지 않고 expired 다",
    (bad) => {
      expect(effectiveStatus({ status: "active", expires_at: bad }, now)).toBe("expired");
    },
  );
});
