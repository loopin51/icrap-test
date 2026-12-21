import { describe, it, expect, vi, beforeEach } from "vitest";

const getUser = vi.fn(async () => ({
  data: { user: null as { id: string; email: string; app_metadata?: { provider?: string; self_signup?: boolean } } | null },
}));
vi.mock("@/lib/supabase/server", () => ({ createServerSupabase: () => ({ auth: { getUser } }) }));

const ensureProfile = vi.fn(async (_userId: string, _email: string, _provider?: string, _meta?: unknown) => ({
  userId: "u1", role: "researcher", status: "active", expiresAt: null as string | null, displayName: null,
}));
vi.mock("@/lib/admin/profiles", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/admin/profiles")>()),
  // 값을 즉시 읽지 않고 호출 시점으로 미룬다 — vi.mock 은 파일 최상단으로 물리적으로
  // 끌어올려지므로, 이 스프레드 객체가 바로 ensureProfile 을 읽으면 아래 const 초기화보다
  // 먼저 실행돼 TDZ ReferenceError 가 난다(admin-audit.test.ts 의 getPool 패턴과 동일한 회피).
  ensureProfile: (userId: string, email: string, provider?: string, meta?: unknown) => ensureProfile(userId, email, provider, meta),
}));

const redirect = vi.fn((to: string) => { throw new Error(`REDIRECT:${to}`); });
vi.mock("next/navigation", () => ({ redirect: (to: string) => redirect(to) }));

import { requireActiveUser, requireAdmin, requireAdminPage, loginRedirectFor } from "@/lib/admin/guard";

beforeEach(() => {
  vi.clearAllMocks();
  getUser.mockResolvedValue({ data: { user: { id: "u1", email: "a@lab.local" } } });
  ensureProfile.mockResolvedValue({ userId: "u1", role: "researcher", status: "active", expiresAt: null, displayName: null });
});

describe("requireActiveUser", () => {
  it("세션이 없으면 unauthenticated", async () => {
    getUser.mockResolvedValue({ data: { user: null } });
    expect(await requireActiveUser()).toEqual({ ok: false, reason: "unauthenticated" });
  });

  it("정지된 계정은 inactive", async () => {
    ensureProfile.mockResolvedValue({ userId: "u1", role: "researcher", status: "suspended", expiresAt: null, displayName: null });
    expect((await requireActiveUser()).ok).toBe(false);
  });

  it("만료된 계정은 inactive — /dashboard 도 막힌다", async () => {
    ensureProfile.mockResolvedValue({ userId: "u1", role: "researcher", status: "active", expiresAt: "2026-01-01T00:00:00Z", displayName: null });
    const r = await requireActiveUser();
    expect(r).toEqual({ ok: false, reason: "inactive", status: "expired" });
  });

  it("승인 대기 계정은 inactive 이고 상태 pending 을 싣는다", async () => {
    ensureProfile.mockResolvedValue({ userId: "u1", role: "researcher", status: "pending", expiresAt: null, displayName: null });
    expect(await requireActiveUser()).toEqual({ ok: false, reason: "inactive", status: "pending" });
  });

  it("유효한 계정은 통과한다", async () => {
    const r = await requireActiveUser();
    expect(r.ok).toBe(true);
  });

  it("로그인 수단(app_metadata.provider)을 ensureProfile 에 넘긴다 — 자가 가입 감사에 남긴다", async () => {
    getUser.mockResolvedValue({ data: { user: { id: "u1", email: "a@lab.local", app_metadata: { provider: "github" } } } });
    await requireActiveUser();
    expect(ensureProfile).toHaveBeenCalledWith("u1", "a@lab.local", "github", { provider: "github" });
  });

  it("app_metadata 를 통째로 넘긴다 — 씨앗 승격이 self_signup 표식을 본다", async () => {
    getUser.mockResolvedValue({ data: { user: { id: "u1", email: "a@lab.local", app_metadata: { provider: "email", self_signup: true } } } });
    await requireActiveUser();
    expect(ensureProfile).toHaveBeenCalledWith("u1", "a@lab.local", "email", { provider: "email", self_signup: true });
  });

  // 읽기 실패를 이유로 열어 주는 경로가 있으면 그것이 곧 우회로가 된다.
  it("프로필을 못 읽으면 닫는 쪽으로 넘어진다", async () => {
    ensureProfile.mockRejectedValue(new Error("db down"));
    expect(await requireActiveUser()).toEqual({ ok: false, reason: "inactive" });
  });
});

describe("requireAdmin", () => {
  it("researcher 는 not_admin", async () => {
    expect(await requireAdmin()).toEqual({ ok: false, reason: "not_admin" });
  });

  it("만료된 admin 은 not_admin 이 아니라 inactive 다", async () => {
    ensureProfile.mockResolvedValue({ userId: "u1", role: "admin", status: "active", expiresAt: "2026-01-01T00:00:00Z", displayName: null });
    expect(await requireAdmin()).toEqual({ ok: false, reason: "inactive", status: "expired" });
  });

  it("유효한 admin 은 통과한다", async () => {
    ensureProfile.mockResolvedValue({ userId: "u1", role: "admin", status: "active", expiresAt: null, displayName: null });
    const r = await requireAdmin();
    expect(r.ok).toBe(true);
  });
});

describe("loginRedirectFor", () => {
  it("미인증은 /login", () => {
    expect(loginRedirectFor({ ok: false, reason: "unauthenticated" })).toBe("/login");
  });
  it("승인 대기는 reason=pending — 정지·만료 문구를 보이면 안 된다", () => {
    expect(loginRedirectFor({ ok: false, reason: "inactive", status: "pending" })).toBe("/login?reason=pending");
  });
  it("정지·만료는 reason=inactive", () => {
    expect(loginRedirectFor({ ok: false, reason: "inactive", status: "suspended" })).toBe("/login?reason=inactive");
    expect(loginRedirectFor({ ok: false, reason: "inactive", status: "expired" })).toBe("/login?reason=inactive");
  });
  it("프로필을 못 읽어 상태를 모르면 reason=inactive — 닫는 쪽 문구", () => {
    expect(loginRedirectFor({ ok: false, reason: "inactive" })).toBe("/login?reason=inactive");
  });
});

describe("requireAdminPage (서버 컴포넌트용)", () => {
  it("미인증은 /login 으로 redirect 한다(던진다)", async () => {
    getUser.mockResolvedValue({ data: { user: null } });
    await expect(requireAdminPage()).rejects.toThrow("REDIRECT:/login");
  });
  it("비관리자는 /dashboard 로 redirect 한다", async () => {
    await expect(requireAdminPage()).rejects.toThrow("REDIRECT:/dashboard");
  });
  it("프로필을 못 읽으면 닫는다", async () => {
    ensureProfile.mockRejectedValue(new Error("db down"));
    await expect(requireAdminPage()).rejects.toThrow("REDIRECT:/dashboard");
  });
  it("유효한 admin 은 게이트 결과를 돌려받는다", async () => {
    ensureProfile.mockResolvedValue({ userId: "u1", role: "admin", status: "active", expiresAt: null, displayName: null });
    const g = await requireAdminPage();
    expect(g.userId).toBe("u1");
    expect(redirect).not.toHaveBeenCalled();
  });
});
