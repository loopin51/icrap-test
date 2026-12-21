// supabase(GoTrue)의 오류 메시지는 영문이고 버전에 따라 문구가 흔들린다. 그대로 화면에 띄우면
// 연구원에게는 읽히지 않는 문자열이 되므로 한국어로 매핑한다.
// 모르는 오류는 일반 문구로 덮는다 — 백엔드 내부 사정을 사용자에게 흘리지 않기 위함이고,
// 원문은 삼키지 않고 호출부에서 서버 콘솔에 남긴다.
const FALLBACK = "로그인에 실패했습니다. 잠시 후 다시 시도해 주세요.";

const RULES: Array<[RegExp, string]> = [
  [/invalid login credentials/i, "이메일 또는 비밀번호가 올바르지 않습니다."],
  [/email not confirmed/i, "이메일 인증이 완료되지 않은 계정입니다. 관리자에게 문의하세요."],
  [/rate limit|too many requests/i, "요청이 너무 잦습니다. 잠시 후 다시 시도해 주세요."],
  [/user not found/i, "이메일 또는 비밀번호가 올바르지 않습니다."],
  [/network|fetch failed/i, "인증 서버에 연결할 수 없습니다. 잠시 후 다시 시도해 주세요."],
];

export function loginErrorMessage(raw: string | null | undefined): string {
  if (!raw) return FALLBACK;
  for (const [pattern, message] of RULES) {
    if (pattern.test(raw)) return message;
  }
  return FALLBACK;
}

// OAuth 콜백 오류는 자유 형식 문장이 아니라 코드로 온다(GoTrue ErrorCode, GitHub 의 access_denied).
// 정규식이 아니라 코드→키 표로 접고, 로그인 화면 URL 에는 이 키만 싣는다 — GoTrue 원문을 URL 로
// 반사하지 않기 위해서다. Map 을 쓰는 이유: 키가 외부 쿼리에서 오므로, 평범한 객체면
// "constructor" 같은 이름이 프로토타입 멤버를 집어 온다.
export type OAuthErrorKey = "cancelled" | "account_conflict" | "no_email" | "signup_disabled" | "not_configured" | "failed";

const OAUTH_CODE_KEYS = new Map<string, OAuthErrorKey>([
  ["access_denied", "cancelled"],
  ["identity_already_exists", "account_conflict"],
  ["email_exists", "account_conflict"],
  ["user_already_exists", "account_conflict"],
  ["conflict", "account_conflict"],
  ["provider_email_needs_verification", "no_email"],
  ["signup_disabled", "signup_disabled"],
]);

export function oauthErrorKey(code: string | null | undefined, description?: string | null): OAuthErrorKey {
  const known = code ? OAUTH_CODE_KEYS.get(code) : undefined;
  if (known) return known;
  // GitHub 계정에서 이메일을 못 가져온 경우 GoTrue 는 전용 코드 없이 server_error 와 이 설명을 준다.
  if (description && /email.*external provider/i.test(description)) return "no_email";
  return "failed";
}

const OAUTH_MESSAGES = new Map<string, string>([
  ["cancelled", "GitHub 로그인이 취소되었습니다."],
  ["account_conflict", "이미 이메일/비밀번호 계정이 있습니다. 기존 방식으로 로그인하거나 관리자에게 문의하세요."],
  ["no_email", "GitHub 계정에서 인증된 이메일을 가져오지 못했습니다. GitHub 에서 이메일을 인증하거나 관리자에게 문의하세요."],
  ["signup_disabled", "지금은 새 계정 가입이 막혀 있습니다. 관리자에게 문의하세요."],
  ["not_configured", "GitHub 로그인이 아직 설정되지 않았습니다. 관리자에게 문의하세요."],
  ["failed", "GitHub 로그인에 실패했습니다. 다시 시도해 주세요."],
]);

export function oauthErrorMessage(key: string | null | undefined): string | null {
  if (!key) return null;
  return OAUTH_MESSAGES.get(key) ?? OAUTH_MESSAGES.get("failed")!;
}
