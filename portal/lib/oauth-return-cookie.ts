// 로그인(sign-in)과 계정 설정의 연동(link)이 콜백 라우트(/auth/callback) 하나를 공유한다.
// 어느 쪽인지는 쿼리가 아니라 이 짧게 사는 쿠키로 구분한다 — redirectTo 에 쿼리를 얹으면
// GoTrue 의 허용 목록이 쿼리스트링까지 정확히 일치해야 해서(glob 이 아닌 리터럴 등록),
// 매 화면마다 등록을 늘려야 하는 취약한 구조가 된다. 두 플로우의 redirectTo 는 항상
// `${origin}/auth/callback` 로 동일하게 유지하고, 어디로 돌아갈지만 쿠키로 기억한다.
export const RETURN_TO_ACCOUNT_COOKIE = "oauth_return_to";
export const RETURN_TO_ACCOUNT_VALUE = "account";
