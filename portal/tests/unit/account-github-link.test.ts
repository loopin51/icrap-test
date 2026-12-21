import { describe, it, expect, vi, beforeEach } from "vitest";
import { RETURN_TO_ACCOUNT_COOKIE, RETURN_TO_ACCOUNT_VALUE } from "@/lib/oauth-return-cookie";

type OAuthArgs = { provider: string; options?: Record<string, unknown> };
const linkIdentity = vi.fn(async (_args: OAuthArgs) => ({
  data: { provider: "github", url: "http://100.100.1.10:8090/auth/v1/user/identities/authorize?provider=github" as string | null },
  error: null as { message: string } | null,
}));

const GITHUB_IDENTITY = { identity_id: "id-github", provider: "github", user_id: "u1", id: "id-github" };
const EMAIL_IDENTITY = { identity_id: "id-email", provider: "email", user_id: "u1", id: "id-email" };
const getUserIdentities = vi.fn(async () => ({
  data: { identities: [EMAIL_IDENTITY, GITHUB_IDENTITY] } as { identities: typeof EMAIL_IDENTITY[] } | null,
  error: null as { message: string } | null,
}));
const unlinkIdentity = vi.fn(async (_identity: typeof GITHUB_IDENTITY) => ({ error: null as { message: string } | null }));

const getUser = vi.fn(async () => ({ data: { user: { id: "u1", email: "r@lab.local" } } }));
vi.mock("@/lib/supabase/server", () => ({
  createServerSupabase: () => ({ auth: { getUserIdentities, unlinkIdentity, linkIdentity, getUser } }),
}));
const { recordAuditQuietly } = vi.hoisted(() => ({ recordAuditQuietly: vi.fn(async (_e: unknown) => {}) }));
vi.mock("@/lib/admin/audit", () => ({ recordAuditQuietly }));

let hdrs = new Headers();
vi.mock("next/headers", () => ({
  headers: () => hdrs,
  cookies: () => ({ set: cookieSet }),
}));
const cookieSet = vi.fn((_name: string, _value: string, _opts?: Record<string, unknown>) => {});

vi.mock("next/navigation", () => ({
  redirect: (to: string) => { throw Object.assign(new Error(`NEXT_REDIRECT:${to}`), { to }); },
}));

import { linkGithub, unlinkGithub } from "@/app/account/actions";

beforeEach(() => {
  linkIdentity.mockClear();
  getUserIdentities.mockClear();
  unlinkIdentity.mockClear();
  cookieSet.mockClear();
  hdrs = new Headers({ host: "100.100.1.10:4001" });
});

function formWith(fields: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
}

describe("linkGithub", () => {
  it("host 헤더가 없으면 failed", async () => {
    hdrs = new Headers();
    await expect(linkGithub()).rejects.toMatchObject({ to: "/account?oauth_error=failed" });
    expect(linkIdentity).not.toHaveBeenCalled();
  });

  it("authorize URL 로 보내고, 계정 화면으로 돌아오라는 쿠키를 심는다", async () => {
    await expect(linkGithub()).rejects.toMatchObject({
      to: "http://100.100.1.10:8090/auth/v1/user/identities/authorize?provider=github",
    });
    expect(linkIdentity).toHaveBeenCalledWith({
      provider: "github",
      options: { redirectTo: "http://100.100.1.10:4001/auth/callback" },
    });
    expect(cookieSet).toHaveBeenCalledWith(
      RETURN_TO_ACCOUNT_COOKIE,
      RETURN_TO_ACCOUNT_VALUE,
      expect.objectContaining({ httpOnly: true, sameSite: "lax" }),
    );
  });

  it("supabase 가 오류를 주면 failed 로 돌려보내고 쿠키를 심지 않는다", async () => {
    linkIdentity.mockResolvedValueOnce({ data: { provider: "github", url: null }, error: { message: "boom" } });
    await expect(linkGithub()).rejects.toMatchObject({ to: "/account?oauth_error=failed" });
    expect(cookieSet).not.toHaveBeenCalled();
  });
});

describe("unlinkGithub", () => {
  it("본인의 identity 중 하나를 찾아 그대로 unlinkIdentity 에 넘긴다 — identityId 문자열만으로 재구성하지 않는다", async () => {
    await expect(unlinkGithub(formWith({ identityId: "id-github" }))).rejects.toMatchObject({ to: "/account" });
    expect(unlinkIdentity).toHaveBeenCalledWith(GITHUB_IDENTITY);
    expect(recordAuditQuietly).toHaveBeenCalledWith(expect.objectContaining({ action: "github_unlinked", actorUserId: "u1" }));
  });

  it("본인 소유가 아닌 identityId 는 실패로 처리하고 unlinkIdentity 를 부르지 않는다", async () => {
    await expect(unlinkGithub(formWith({ identityId: "someone-elses-id" }))).rejects.toMatchObject({
      to: "/account?oauth_error=failed",
    });
    expect(unlinkIdentity).not.toHaveBeenCalled();
  });

  it("identities 조회 자체가 실패하면 failed", async () => {
    getUserIdentities.mockResolvedValueOnce({ data: null, error: { message: "db down" } });
    await expect(unlinkGithub(formWith({ identityId: "id-github" }))).rejects.toMatchObject({
      to: "/account?oauth_error=failed",
    });
  });

  it("unlinkIdentity 자체가 오류를 주면(예: single_identity_not_deletable) failed", async () => {
    unlinkIdentity.mockResolvedValueOnce({ error: { message: "single identity" } });
    await expect(unlinkGithub(formWith({ identityId: "id-github" }))).rejects.toMatchObject({
      to: "/account?oauth_error=failed",
    });
  });
});
