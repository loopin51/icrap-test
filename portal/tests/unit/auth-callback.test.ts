import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

type Exchange = { data: { user: { email?: string | null } | null }; error: { code?: string; message: string } | null };
const exchangeCodeForSession = vi.fn(async (_code: string): Promise<Exchange> => ({
  data: { user: { email: "a@lab.local" } }, error: null,
}));
const signOut = vi.fn(async () => ({ error: null }));
vi.mock("@/lib/supabase/server", () => ({
  createServerSupabase: () => ({ auth: { exchangeCodeForSession, signOut } }),
}));
const { recordAuditQuietly } = vi.hoisted(() => ({ recordAuditQuietly: vi.fn(async (_e: unknown) => {}) }));
vi.mock("@/lib/admin/audit", () => ({ recordAuditQuietly }));
type P = { status: string; displayName: string | null; studentId: string | null };
const { ensureProfile } = vi.hoisted(() => ({
  ensureProfile: vi.fn(async (..._a: unknown[]): Promise<P> => ({ status: "active", displayName: null, studentId: null })),
}));
vi.mock("@/lib/admin/profiles", () => ({ ensureProfile }));

import { GET } from "@/app/auth/callback/route";
import { RETURN_TO_ACCOUNT_COOKIE } from "@/lib/oauth-return-cookie";

const call = (query: string, cookie?: string) =>
  GET(new NextRequest(`http://127.0.0.1:4001/auth/callback${query}`, cookie ? { headers: { cookie } } : undefined));
const location = async (query: string, cookie?: string) => {
  const res = await call(query, cookie);
  expect(res.status).toBe(303);
  return res.headers.get("location");
};

beforeEach(() => { exchangeCodeForSession.mockClear(); signOut.mockClear(); recordAuditQuietly.mockClear(); ensureProfile.mockClear(); });

describe("GET /auth/callback", () => {
  it("코드를 세션으로 바꾸고 /dashboard 로 보낸다", async () => {
    expect(await location("?code=abc")).toBe("/dashboard");
    expect(exchangeCodeForSession).toHaveBeenCalledWith("abc");
  });

  it("아무 파라미터도 없으면 /login", async () => {
    expect(await location("")).toBe("/login");
    expect(exchangeCodeForSession).not.toHaveBeenCalled();
  });

  it("GitHub 에서 취소하면 교환하지 않고 cancelled", async () => {
    expect(await location("?error=access_denied&error_description=The+user+has+denied")).toBe("/login?oauth_error=cancelled");
    expect(exchangeCodeForSession).not.toHaveBeenCalled();
  });

  it("error_code 가 error 보다 구체적이면 그것을 쓴다", async () => {
    expect(await location("?error=server_error&error_code=identity_already_exists")).toBe("/login?oauth_error=account_conflict");
  });

  it("error_code 가 모르는 값이어도 error 가 access_denied 면 cancelled", async () => {
    expect(await location("?error=access_denied&error_code=unexpected_failure")).toBe("/login?oauth_error=cancelled");
  });

  it("이메일 획득 실패 설명은 no_email 이고, 원문을 URL 로 반사하지 않는다", async () => {
    const loc = await location("?error=server_error&error_description=Error+getting+user+email+from+external+provider");
    expect(loc).toBe("/login?oauth_error=no_email");
    expect(loc).not.toContain("external");
  });

  it("교환이 실패하면 코드로 키를 정한다", async () => {
    exchangeCodeForSession.mockResolvedValueOnce({ data: { user: null }, error: { code: "bad_code_verifier", message: "code verifier mismatch" } });
    expect(await location("?code=abc")).toBe("/login?oauth_error=failed");
  });

  it("교환은 됐는데 이메일이 없으면 세션을 끊고 no_email — Coder 사용자명 유도가 이메일을 전제한다", async () => {
    exchangeCodeForSession.mockResolvedValueOnce({ data: { user: { email: null } }, error: null });
    expect(await location("?code=abc")).toBe("/login?oauth_error=no_email");
    expect(signOut).toHaveBeenCalled();
  });

  it("oauth_return_to 쿠키가 없어도(일반 로그인 경로) 응답이 그 쿠키를 항상 지운다 — 다음 흐름에 잘못 이어지면 안 된다", async () => {
    const res = await call("?code=abc");
    const setCookie = res.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain(`${RETURN_TO_ACCOUNT_COOKIE}=`);
    expect(setCookie).toMatch(/max-age=0/i);
  });

  describe("oauth_return_to=account 쿠키 — 계정 설정에서 연동을 시작한 경우", () => {
    const cookie = `${RETURN_TO_ACCOUNT_COOKIE}=account`;

    it("성공하면 /dashboard 가 아니라 /account 로 보낸다", async () => {
      expect(await location("?code=abc", cookie)).toBe("/account");
    });

    it("오류도 /login 이 아니라 /account 로 보낸다", async () => {
      expect(await location("?error=access_denied", cookie)).toBe("/account?oauth_error=cancelled");
    });

    it("아무 파라미터도 없으면 /account", async () => {
      expect(await location("", cookie)).toBe("/account");
    });

    it("쿠키를 지운다 — 다음 로그인 흐름에 잘못 이어지면 안 된다", async () => {
      const res = await call("?code=abc", cookie);
      const setCookie = res.headers.get("set-cookie") ?? "";
      expect(setCookie).toContain(`${RETURN_TO_ACCOUNT_COOKIE}=`);
      expect(setCookie).toMatch(/max-age=0/i);
    });

    it("쿠키 값이 account 가 아니면 무시하고 기존과 같이 /dashboard·/login 으로 보낸다", async () => {
      expect(await location("?code=abc", `${RETURN_TO_ACCOUNT_COOKIE}=bogus`)).toBe("/dashboard");
    });
  });



  // 2026-10-04 감사 전범위 확대: 같은 콜백이 로그인과 연동을 함께 처리하므로 기록도 둘로 갈린다.
  it("로그인으로 들어오면 provider=github 로그인을 남기고, 연동으로 들어오면 github_linked 를 남긴다", async () => {
    exchangeCodeForSession.mockResolvedValue({ data: { user: { id: "u1", email: "a@lab.local" } as never }, error: null });
    await call("?code=abc");
    expect(recordAuditQuietly).toHaveBeenLastCalledWith(expect.objectContaining({ action: "login", actorUserId: "u1", detail: expect.objectContaining({ provider: "github" }) }));
    await call("?code=abc", `${RETURN_TO_ACCOUNT_COOKIE}=account`);
    expect(recordAuditQuietly).toHaveBeenLastCalledWith(expect.objectContaining({ action: "github_linked", actorUserId: "u1" }));
    exchangeCodeForSession.mockResolvedValue({ data: { user: { email: "a@lab.local" } }, error: null });
  });

  it("교환이 실패하면 아무것도 남기지 않는다", async () => {
    exchangeCodeForSession.mockResolvedValueOnce({ data: { user: null }, error: { message: "bad code" } });
    await call("?code=abc");
    expect(recordAuditQuietly).not.toHaveBeenCalled();
  });

  describe("GitHub 가입의 이름·학번", () => {
    it("승인 대기인데 학번이 없으면 /signup/details 로 보낸다", async () => {
      ensureProfile.mockResolvedValueOnce({ status: "pending", displayName: null, studentId: null });
      expect(await location("?code=abc")).toBe("/signup/details");
    });

    it("승인 대기라도 이미 적었으면 /dashboard(게이트가 승인 대기 안내로 보낸다)", async () => {
      ensureProfile.mockResolvedValueOnce({ status: "pending", displayName: "김", studentId: "20261234" });
      expect(await location("?code=abc")).toBe("/dashboard");
    });

    it("승인된 계정은 학번이 없어도 막지 않는다", async () => {
      expect(await location("?code=abc")).toBe("/dashboard");
    });

    it("프로필을 못 읽으면 예전처럼 /dashboard 로 간다", async () => {
      ensureProfile.mockRejectedValueOnce(new Error("db down"));
      expect(await location("?code=abc")).toBe("/dashboard");
    });

    it("계정 연동 경로는 프로필을 보지 않는다", async () => {
      await location("?code=abc", `${RETURN_TO_ACCOUNT_COOKIE}=account`);
      expect(ensureProfile).not.toHaveBeenCalled();
    });
  });
});
