import { describe, it, expect } from "vitest";
import { loginErrorMessage, oauthErrorKey, oauthErrorMessage } from "@/lib/auth-errors";

describe("loginErrorMessage", () => {
  it("자격증명 오류를 한국어로 바꾼다", () => {
    expect(loginErrorMessage("Invalid login credentials")).toBe("이메일 또는 비밀번호가 올바르지 않습니다.");
  });

  it("이메일 미인증을 안내한다", () => {
    expect(loginErrorMessage("Email not confirmed")).toBe("이메일 인증이 완료되지 않은 계정입니다. 관리자에게 문의하세요.");
  });

  it("요청 과다를 안내한다", () => {
    expect(loginErrorMessage("Email rate limit exceeded")).toContain("잠시 후");
  });

  it("대소문자가 달라도 매칭된다 — GoTrue 문구가 버전마다 흔들린다", () => {
    expect(loginErrorMessage("invalid login credentials")).toBe("이메일 또는 비밀번호가 올바르지 않습니다.");
  });

  it("모르는 오류는 일반 문구로 덮는다 — 영문 원문을 사용자에게 흘리지 않는다", () => {
    const msg = loginErrorMessage("some unexpected backend explosion");
    expect(msg).toBe("로그인에 실패했습니다. 잠시 후 다시 시도해 주세요.");
    expect(msg).not.toContain("explosion");
  });

  it("빈 문자열도 일반 문구", () => {
    expect(loginErrorMessage("")).toBe("로그인에 실패했습니다. 잠시 후 다시 시도해 주세요.");
  });
});

describe("oauthErrorKey", () => {
  it("GitHub 에서 취소하면 cancelled", () => {
    expect(oauthErrorKey("access_denied")).toBe("cancelled");
  });

  it.each(["identity_already_exists", "email_exists", "user_already_exists", "conflict"])(
    "계정 충돌 코드(%s)는 account_conflict",
    (code) => { expect(oauthErrorKey(code)).toBe("account_conflict"); },
  );

  it("provider 이메일 미인증은 no_email", () => {
    expect(oauthErrorKey("provider_email_needs_verification")).toBe("no_email");
  });

  it("코드가 없어도 GoTrue 의 이메일 획득 실패 설명이면 no_email", () => {
    expect(oauthErrorKey("server_error", "Error getting user email from external provider")).toBe("no_email");
  });

  it("가입 차단은 signup_disabled", () => {
    expect(oauthErrorKey("signup_disabled")).toBe("signup_disabled");
  });

  it.each(["bad_code_verifier", "flow_state_expired", "", null, undefined])(
    "그 외(%s)는 failed",
    (code) => { expect(oauthErrorKey(code)).toBe("failed"); },
  );

  // 쿼리 파라미터는 외부 입력이다. 평범한 객체로 매핑하면 "constructor" 가 Object.prototype 의
  // 함수를 집어 와 키 대신 함수가 반환된다.
  it.each(["constructor", "__proto__", "toString"])("프로토타입 이름(%s)은 failed", (code) => {
    expect(oauthErrorKey(code)).toBe("failed");
  });
});

describe("oauthErrorMessage", () => {
  it("키가 없으면 null — 안내를 띄우지 않는다", () => {
    expect(oauthErrorMessage(null)).toBeNull();
    expect(oauthErrorMessage("")).toBeNull();
  });

  it("알려진 키는 정해진 문구", () => {
    expect(oauthErrorMessage("cancelled")).toBe("GitHub 로그인이 취소되었습니다.");
    expect(oauthErrorMessage("account_conflict")).toBe(
      "이미 이메일/비밀번호 계정이 있습니다. 기존 방식으로 로그인하거나 관리자에게 문의하세요.",
    );
    expect(oauthErrorMessage("not_configured")).toBe("GitHub 로그인이 아직 설정되지 않았습니다. 관리자에게 문의하세요.");
  });

  it("모르는 키는 일반 실패 문구 — 조작된 쿼리를 그대로 보이지 않는다", () => {
    expect(oauthErrorMessage("<script>")).toBe("GitHub 로그인에 실패했습니다. 다시 시도해 주세요.");
    expect(oauthErrorMessage("toString")).toBe("GitHub 로그인에 실패했습니다. 다시 시도해 주세요.");
  });
});
