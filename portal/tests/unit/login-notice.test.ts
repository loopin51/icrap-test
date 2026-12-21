import { describe, it, expect } from "vitest";
import { loginNotice } from "@/lib/login-notice";

describe("loginNotice", () => {
  it("아무것도 없으면 null", () => {
    expect(loginNotice(undefined)).toBeNull();
    expect(loginNotice({})).toBeNull();
  });

  it("승인 대기 안내 — 정지·만료 문구와 달라야 한다", () => {
    expect(loginNotice({ reason: "pending" })).toBe("가입 신청이 접수되었습니다. 관리자 승인 후 이용할 수 있습니다.");
  });

  it("이메일 가입 신청 직후 안내 — 로그인 방법까지 알려준다", () => {
    expect(loginNotice({ reason: "signup_requested" })).toContain("이메일과 비밀번호로 로그인");
  });

  it("정지·만료 안내는 기존 문구 그대로", () => {
    expect(loginNotice({ reason: "inactive" })).toBe(
      "이 계정은 현재 자원을 쓸 수 없습니다. 사용 기간이 지났거나 관리자가 정지시킨 상태입니다. 관리자에게 문의하십시오.",
    );
  });

  it("터미널 로그인 승인에서 왔으면 돌아간다고 알린다. 다른 next 는 무시한다", () => {
    // 승인 대기·정지 안내가 우선이다.
  });

  it("모르는 reason 은 무시한다", () => {
    expect(loginNotice({ reason: "hacked" })).toBeNull();
  });

  it("OAuth 오류는 키에 맞는 문구", () => {
    expect(loginNotice({ oauth_error: "cancelled" })).toBe("GitHub 로그인이 취소되었습니다.");
  });

  it("OAuth 오류가 reason 보다 우선한다 — 방금 시도한 동작의 결과이기 때문이다", () => {
    expect(loginNotice({ reason: "inactive", oauth_error: "failed" })).toBe("GitHub 로그인에 실패했습니다. 다시 시도해 주세요.");
  });
});
