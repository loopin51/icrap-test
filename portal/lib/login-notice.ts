import { oauthErrorMessage } from "@/lib/auth-errors";

export interface LoginSearchParams {
  reason?: string;
  oauth_error?: string;
}

const PENDING = "가입 신청이 접수되었습니다. 관리자 승인 후 이용할 수 있습니다.";
const SIGNUP_REQUESTED = "가입 신청이 접수되었습니다. 관리자가 승인하면 방금 정한 이메일과 비밀번호로 로그인할 수 있습니다.";
const INACTIVE = "이 계정은 현재 자원을 쓸 수 없습니다. 사용 기간이 지났거나 관리자가 정지시킨 상태입니다. 관리자에게 문의하십시오.";

// reason 은 lib/admin/guard.ts 의 loginRedirectFor 와 가입 액션(app/signup/actions.ts), oauth_error 는 app/auth/callback 과 로그인 액션이 싣는다.
export function loginNotice(sp?: LoginSearchParams): string | null {
  if (sp?.oauth_error) return oauthErrorMessage(sp.oauth_error);
  if (sp?.reason === "pending") return PENDING;
  if (sp?.reason === "signup_requested") return SIGNUP_REQUESTED;
  if (sp?.reason === "inactive") return INACTIVE;
  return null;
}
