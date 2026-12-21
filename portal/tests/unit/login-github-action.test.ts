import { describe, it, expect, vi, beforeEach } from "vitest";

type OAuthArgs = { provider: string; options?: Record<string, unknown> };
const signInWithOAuth = vi.fn(async (_args: OAuthArgs) => ({
  data: { provider: "github", url: "https://icrap.example.test/auth/v1/authorize?provider=github" as string | null },
  error: null as { message: string } | null,
}));
let oauthClient: { auth: { signInWithOAuth: typeof signInWithOAuth } } | null = null;
vi.mock("@/lib/supabase/server", () => ({
  createServerSupabase: vi.fn(),
  createOAuthStartSupabase: () => oauthClient,
}));
let hdrs = new Headers();
const { cookieSet } = vi.hoisted(() => ({ cookieSet: vi.fn((..._a: unknown[]) => {}) }));
vi.mock("next/headers", () => ({ headers: () => hdrs, cookies: () => ({ set: cookieSet }) }));
// next 의 redirect 는 던져서 흐름을 끊는다. 같은 성질을 흉내내야 "리다이렉트 뒤 코드가 안 돈다" 가 검증된다.
vi.mock("next/navigation", () => ({
  redirect: (to: string) => { throw Object.assign(new Error(`NEXT_REDIRECT:${to}`), { to }); },
}));

import { signInWithGitHub } from "@/app/login/actions";

const call = () => signInWithGitHub({});

beforeEach(() => {
  signInWithOAuth.mockClear();
  cookieSet.mockClear();
  oauthClient = { auth: { signInWithOAuth } };
  hdrs = new Headers({ host: "icrap.example.test", "x-forwarded-proto": "https" });
});

describe("signInWithGitHub", () => {
  it("공개 주소가 설정되지 않았으면 not_configured 로 돌려보낸다", async () => {
    oauthClient = null;
    await expect(call()).rejects.toMatchObject({ to: "/login?oauth_error=not_configured" });
  });

  // redirect() 로 보내면 포털과 같은 origin 인 /auth/v1/authorize 를 Next.js 가 앱 내부 페이지로
  // 처리해 404 가 난다(2026-09-19 라이브). URL 을 돌려주고 화면이 window.location 으로 이동해야 한다.
  it("authorize URL 을 redirect() 하지 않고 돌려준다", async () => {
    await expect(call()).resolves.toEqual({ url: "https://icrap.example.test/auth/v1/authorize?provider=github" });
  });

  it("접속한 호스트의 /auth/callback 으로 돌아오게 한다", async () => {
    await call();
    expect(signInWithOAuth).toHaveBeenCalledWith({
      provider: "github",
      options: { redirectTo: "https://icrap.example.test/auth/callback" },
    });
  });

  // skipBrowserRedirect 를 넘기면 URL 에 skip_http_redirect=true 가 붙어 GoTrue 가 302 대신 JSON 을 준다.
  it("skipBrowserRedirect 를 넘기지 않는다", async () => {
    await call();
    expect(signInWithOAuth.mock.calls[0][0].options).not.toHaveProperty("skipBrowserRedirect");
  });

  it("x-forwarded-proto 가 없으면 http 를 쓴다", async () => {
    hdrs = new Headers({ host: "100.100.1.10:4000" });
    await call();
    expect(signInWithOAuth.mock.calls[0][0].options).toEqual({ redirectTo: "http://100.100.1.10:4000/auth/callback" });
  });

  it("host 헤더가 없으면 failed", async () => {
    hdrs = new Headers();
    await expect(call()).rejects.toMatchObject({ to: "/login?oauth_error=failed" });
    expect(signInWithOAuth).not.toHaveBeenCalled();
  });

  it("supabase 가 오류를 주면 failed", async () => {
    signInWithOAuth.mockResolvedValueOnce({ data: { provider: "github", url: null }, error: { message: "boom" } });
    await expect(call()).rejects.toMatchObject({ to: "/login?oauth_error=failed" });
  });


  it("일반 로그인은 쿠키를 심지 않는다", async () => {
    await call();
    expect(cookieSet).not.toHaveBeenCalled();
  });
});
