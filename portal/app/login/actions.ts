"use server";
import { headers } from "next/headers";
import { createServerSupabase, createOAuthStartSupabase } from "@/lib/supabase/server";
import { redirect } from "next/navigation";
import { loginErrorMessage } from "@/lib/auth-errors";
import type { OAuthStartState } from "@/lib/oauth-start-state";
import { recordAuditQuietly } from "@/lib/admin/audit";

export async function signIn(_prev: unknown, formData: FormData) {
  const email = String(formData.get("email") ?? "");
  const password = String(formData.get("password") ?? "");
  const sb = createServerSupabase();
  const { data, error } = await sb.auth.signInWithPassword({ email, password });
  if (error) {
    // 원문은 삼키지 않고 서버 로그에만 남긴다 — 사용자에게는 한국어 문구만 보여준다.
    console.error("[login] supabase signIn failed:", error.message);
    // 실패도 남긴다(대입 공격의 흔적). 행위자는 모른다 — 없는 이메일일 수 있다. 비밀번호는 어디에도 남기지 않는다.
    const tried = email.trim().toLowerCase().slice(0, 254);
    await recordAuditQuietly({
      actorUserId: null, action: "login_failed", targetType: "user", targetId: tried || "(빈 이메일)",
      detail: { email: tried, provider: "email", reason: error.message.slice(0, 200) },
    });
    return { error: loginErrorMessage(error.message) };
  }
  if (data.user) {
    await recordAuditQuietly({
      actorUserId: data.user.id, action: "login", targetType: "user", targetId: data.user.id,
      detail: { email: data.user.email, actorEmail: data.user.email, provider: "email" },
    });
  }
  redirect("/dashboard");
}

// 성공하면 redirect() 하지 않고 URL 을 돌려준다 — 호출한 화면이 window.location 으로 이동한다.
// 포털과 GoTrue 가 같은 도메인의 경로로 나뉘어 있으면(https://icrap.example.test/ 와 /auth/v1/*)
// authorize URL 이 포털과 같은 origin 이 되고, 서버 액션의 redirect() 는 같은 origin 목적지를
// 앱 내부 페이지 이동으로 처리한다. /auth/v1/authorize 는 Next.js 페이지가 아니라 Next.js 가
// 자기 404 를 띄운다(2026-09-19 라이브 실측). 오류 경로(/login?...)는 실제 앱 페이지라 그대로 redirect() 한다.
export async function signInWithGitHub(_prev: OAuthStartState): Promise<OAuthStartState> {
  const sb = createOAuthStartSupabase();
  if (!sb) redirect("/login?oauth_error=not_configured");

  // 돌아올 주소는 사용자가 접속한 호스트를 따른다. PKCE verifier 쿠키가 그 호스트에 심기므로
  // 다른 호스트(tailnet IP ↔ MagicDNS 이름)로 돌아오면 교환이 실패한다. 조작된 host 는 GoTrue 의
  // 허용 목록(ADDITIONAL_REDIRECT_URLS)이 거른다.
  const h = headers();
  const host = h.get("host");
  if (!host) redirect("/login?oauth_error=failed");
  const proto = h.get("x-forwarded-proto") ?? "http";

  // skipBrowserRedirect 는 넘기지 않는다: 넘기면 URL 에 skip_http_redirect=true 가 붙어 GoTrue 가
  // 302 대신 JSON 을 준다. 서버에서는 옵션이 없어도 브라우저 이동을 시도하지 않고 URL 만 돌려준다.
  const { data, error } = await sb.auth.signInWithOAuth({
    provider: "github",
    options: { redirectTo: `${proto}://${host}/auth/callback` },
  });
  const url = data?.url;
  if (error || !url) {
    console.error("[login] github oauth start failed:", error?.message);
    redirect("/login?oauth_error=failed");
  }
  return { url };
}
