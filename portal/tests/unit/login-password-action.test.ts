import { describe, it, expect, vi, beforeEach } from "vitest";

type SignIn = { data: { user: { id: string; email: string } | null }; error: { message: string } | null };
const signInWithPassword = vi.fn(async (_c: { email: string; password: string }): Promise<SignIn> => ({
  data: { user: { id: "u1", email: "r@lab.local" } }, error: null,
}));
vi.mock("@/lib/supabase/server", () => ({
  createServerSupabase: () => ({ auth: { signInWithPassword } }),
  createOAuthStartSupabase: () => null,
}));
vi.mock("next/headers", () => ({ headers: () => new Headers() }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => { throw Object.assign(new Error(`NEXT_REDIRECT:${to}`), { to }); },
}));
const { recordAuditQuietly } = vi.hoisted(() => ({ recordAuditQuietly: vi.fn(async (_e: unknown) => {}) }));
vi.mock("@/lib/admin/audit", () => ({ recordAuditQuietly }));

import { signIn } from "@/app/login/actions";

const form = (email: string, password: string) => {
  const f = new FormData();
  f.set("email", email);
  f.set("password", password);
  return f;
};

beforeEach(() => {
  signInWithPassword.mockClear();
  recordAuditQuietly.mockClear();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("signIn 감사 기록", () => {
  it("성공하면 본인을 행위자로 login 을 남기고 대시보드로 간다", async () => {
    await expect(signIn(null, form("r@lab.local", "pw-123456789012"))).rejects.toMatchObject({ to: "/dashboard" });
    expect(recordAuditQuietly).toHaveBeenCalledWith(expect.objectContaining({
      action: "login", actorUserId: "u1", targetId: "u1", detail: expect.objectContaining({ provider: "email" }),
    }));
  });


  it("실패하면 행위자 없이 login_failed 를 남기고, 비밀번호는 어디에도 남기지 않는다", async () => {
    signInWithPassword.mockResolvedValueOnce({ data: { user: null }, error: { message: "Invalid login credentials" } });
    const out = await signIn(null, form(" Who@Lab.Local ", "secret-password-xyz"));
    expect(out).toHaveProperty("error");
    const entry = recordAuditQuietly.mock.calls[0][0] as Record<string, unknown>;
    expect(entry).toMatchObject({ action: "login_failed", actorUserId: null, targetId: "who@lab.local" });
    expect(JSON.stringify(entry)).not.toContain("secret-password-xyz");
  });
});
