import { describe, it, expect } from "vitest";
import { tokenDaysRemaining } from "@/lib/k8s/token-expiry";

// exp(초)를 담은 최소 JWT 를 만든다. 서명은 검증하지 않으므로 형태만 맞으면 된다.
function jwt(payload: Record<string, unknown>): string {
  const b64 = (o: unknown) =>
    Buffer.from(JSON.stringify(o)).toString("base64url");
  return `${b64({ alg: "RS256" })}.${b64(payload)}.sig`;
}

const NOW = new Date("2026-09-04T00:00:00Z");
const at = (iso: string) => Math.floor(new Date(iso).getTime() / 1000);

describe("tokenDaysRemaining", () => {
  it("남은 일수를 내림해서 돌려준다", () => {
    expect(tokenDaysRemaining(jwt({ exp: at("2026-12-03T00:00:00Z") }), NOW)).toBe(90);
  });

  it("하루가 채 안 남았으면 0", () => {
    expect(tokenDaysRemaining(jwt({ exp: at("2026-09-04T20:00:00Z") }), NOW)).toBe(0);
  });

  it("이미 만료됐으면 음수 — UI 가 '만료됨'과 '임박'을 구분할 수 있어야 한다", () => {
    expect(tokenDaysRemaining(jwt({ exp: at("2026-09-01T00:00:00Z") }), NOW)).toBe(-3);
  });

  // 아래는 전부 null 이어야 한다. 만료일을 모르는 것과 "임박하지 않음"은 다르다 —
  // 알 수 없을 때 큰 수를 돌려주면 만료 경고가 영원히 안 뜬다.
  it("exp 가 없으면 null", () => {
    expect(tokenDaysRemaining(jwt({ sub: "x" }), NOW)).toBeNull();
  });

  it("JWT 가 아니면 null — SA 토큰이 항상 JWT 라는 보장은 없다", () => {
    expect(tokenDaysRemaining("not-a-jwt", NOW)).toBeNull();
    expect(tokenDaysRemaining("a.b", NOW)).toBeNull();
  });

  it("payload 가 깨졌으면 null (예외를 던지지 않는다)", () => {
    expect(tokenDaysRemaining("aaa.!!!not-base64!!!.sig", NOW)).toBeNull();
  });

  it("exp 가 숫자가 아니면 null", () => {
    expect(tokenDaysRemaining(jwt({ exp: "곧" }), NOW)).toBeNull();
  });

  it("빈 문자열은 null", () => {
    expect(tokenDaysRemaining("", NOW)).toBeNull();
  });
});
