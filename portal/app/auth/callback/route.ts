import { NextResponse, type NextRequest } from "next/server";
import { createServerSupabase } from "@/lib/supabase/server";
import { oauthErrorKey, type OAuthErrorKey } from "@/lib/auth-errors";
import { RETURN_TO_ACCOUNT_COOKIE, RETURN_TO_ACCOUNT_VALUE } from "@/lib/oauth-return-cookie";
import { recordAuditQuietly } from "@/lib/admin/audit";
import { ensureProfile } from "@/lib/admin/profiles";
import { needsSignupDetails } from "@/lib/signup";

// GitHub → GoTrue(/auth/v1/callback) → 여기. GoTrue 가 redirect_to 로 PKCE 코드나 오류를 실어 보낸다.
// Location 은 상대 경로로 만든다 — dev 4001 / 라이브 4000 / 향후 도메인을 코드가 알 필요가 없게
// (/api/logout 과 같은 방식). 교환이 심는 세션 쿠키는 createServerSupabase 의 cookies() 가 응답에 싣는다.
// oauth_return_to 쿠키는 이 라우트가 어느 분기로 가든 항상 지운다 — "account" 가 아닌 이상한 값으로
// 남아있는 경우나, 연동을 시작했다가 GitHub 탭을 닫고 별도로 일반 로그인을 하는 경우까지 대비해
// 다음 로그인 흐름까지 새지 않게 한다.
function to(location: string): NextResponse {
  const res = new NextResponse(null, { status: 303, headers: { location } });
  res.cookies.set(RETURN_TO_ACCOUNT_COOKIE, "", { path: "/", maxAge: 0 });
  return res;
}

export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams;
  // 계정 설정에서 GitHub 연동을 시작했다면 성공하든 실패하든 /account 로 돌아간다 — 그 화면이
  // 오류를 보여주고 연동 목록을 최신 상태로 다시 그린다.
  const returnTo = req.cookies.get(RETURN_TO_ACCOUNT_COOKIE)?.value;
  const returnToAccount = returnTo === RETURN_TO_ACCOUNT_VALUE;
  const base = returnToAccount ? "/account" : "/login";
  const toBaseWith = (key: OAuthErrorKey) => to(`${base}${base.includes("?") ? "&" : "?"}oauth_error=${key}`);

  const errorCode = q.get("error_code");
  const errorName = q.get("error");
  if (errorCode || errorName) {
    const description = q.get("error_description");
    // 원문은 서버 로그에만 남긴다. 화면으로는 정해진 키만 보낸다.
    console.error("[auth/callback] provider error:", errorName, errorCode, description);
    const byCode = oauthErrorKey(errorCode, description);
    return toBaseWith(byCode !== "failed" ? byCode : oauthErrorKey(errorName, description));
  }

  const code = q.get("code");
  if (!code) return to(base);

  const sb = createServerSupabase();
  const { data, error } = await sb.auth.exchangeCodeForSession(code);
  if (error) {
    console.error("[auth/callback] exchange failed:", error.code, error.message);
    return toBaseWith(oauthErrorKey(error.code, error.message));
  }
  // lib/identity.ts 의 Coder 사용자명 유도가 이메일을 전제한다. 여기서 막지 않으면 승인 후 첫
  // 워크스페이스 조작에서 알 수 없는 오류로 깨진다. 연동(link) 은 이미 이메일이 있는 계정에
  // 더하는 것이라 이 경로를 거의 타지 않지만, 방어적으로 동일하게 검사한다.
  if (!data.user?.email) {
    await sb.auth.signOut();
    return toBaseWith("no_email");
  }
  // 같은 콜백을 로그인과 연동이 함께 쓴다. 어느 쪽인지는 oauth_return_to 쿠키가 가른다(위 주석).
  const u = data.user;
  await recordAuditQuietly(
    returnToAccount
      ? { actorUserId: u.id, action: "github_linked", targetType: "user", targetId: u.id, detail: { email: u.email, actorEmail: u.email } }
      : { actorUserId: u.id, action: "login", targetType: "user", targetId: u.id, detail: { email: u.email, actorEmail: u.email, provider: "github" } },
  );
  if (returnToAccount) return to("/account");
  // GitHub 는 이름·학번을 주지 않는다. 처음 가입한(승인 대기) 계정은 그것을 적는 화면으로 보낸다.
  // 프로필을 못 읽으면 예전처럼 /dashboard 로 간다 — 그쪽 게이트가 상태를 다시 보고 닫는다.
  try {
    const profile = await ensureProfile(u.id, data.user.email, u.app_metadata?.provider, u.app_metadata);
    if (needsSignupDetails(profile)) return to("/signup/details");
  } catch (e) {
    console.error("[auth/callback] profile check failed:", (e as Error).message);
  }
  return to("/dashboard");
}
