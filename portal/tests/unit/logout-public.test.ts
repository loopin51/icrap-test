import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const signOut = vi.fn(async () => ({}));
vi.mock("@/lib/supabase/server", () => ({
  createServerSupabase: () => ({ auth: { getUser: async () => ({ data: { user: { id: "u1", email: "a@lab.local" } } }), signOut } }),
}));
vi.mock("@/lib/admin/audit", () => ({ recordAuditQuietly: vi.fn(async () => {}) }));

import { POST as logoutPOST } from "@/app/api/logout/route";
import { GET as coderLogoutGET } from "@/app/lab-portal/logout/route";

const envBackup = { ...process.env };
beforeEach(() => {
  vi.clearAllMocks();
  process.env.CODER_PUBLIC_URL = "https://coder.example.test";
  process.env.SUPABASE_PUBLIC_URL = "https://icrap.example.test";
});
afterEach(() => { process.env = { ...envBackup }; });

const out = (host: string) => logoutPOST(new Request("https://x/api/logout", { method: "POST", headers: { host } }));

describe("/api/logout", () => {
  it("공개 포털 호스트면 Coder 호스트의 로그아웃 경로를 거쳐 보낸다(다른 호스트 쿠키는 여기서 못 지운다)", async () => {
    const res = await out("icrap.example.test");
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("https://coder.example.test/lab-portal/logout");
    expect(signOut).toHaveBeenCalled();
  });
  it("tailnet 호스트면 예전처럼 /login 으로 보내고 같은 호스트 쿠키를 지운다", async () => {
    const res = await out("100.100.1.10:4000");
    expect(res.headers.get("location")).toBe("/login");
    expect(res.headers.get("set-cookie") ?? "").toMatch(/coder_session_token=;/);
  });
  it("CODER_PUBLIC_URL 이 없으면 공개 호스트여도 /login 이다", async () => {
    delete process.env.CODER_PUBLIC_URL;
    expect((await out("icrap.example.test")).headers.get("location")).toBe("/login");
  });
});

describe("/lab-portal/logout — 공개 Coder 호스트", () => {
  const get = (host = "coder.example.test") => coderLogoutGET(new Request("https://coder.example.test/lab-portal/logout", { headers: { host } }));

  it("요청마다 실행된다(force-dynamic)", async () => {
    expect((await import("@/app/lab-portal/logout/route")).dynamic).toBe("force-dynamic");
  });
  it("이 호스트의 Coder 세션 쿠키를 지우고 설정된 포털 /login 으로 돌려보낸다", async () => {
    const res = await get();
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("https://icrap.example.test/login");
    const cookie = res.headers.get("set-cookie") ?? "";
    expect(cookie).toMatch(/coder_session_token=;/);
    expect(cookie).toMatch(/Max-Age=0/i);
    expect(cookie).toContain("Secure");
    expect(cookie.toLowerCase()).not.toContain("domain=");
  });
  it("공개 Coder 호스트가 아닌 곳으로 들어오면 404", async () => {
    expect((await get("icrap.example.test")).status).toBe(404);
  });
  it("공개 주소 설정이 없으면 404", async () => {
    delete process.env.SUPABASE_PUBLIC_URL;
    expect((await get()).status).toBe(404);
  });
});
