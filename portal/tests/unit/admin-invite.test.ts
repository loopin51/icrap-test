import { describe, it, expect, vi, beforeEach } from "vitest";

const query = vi.fn(async (_sql: string, _params?: unknown[]) => ({ rows: [] as any[] }));
vi.mock("@/lib/db", () => ({ getPool: () => ({ query }) }));

const recordAudit = vi.fn(async (_e: unknown) => {});
// recordAudit 을 직접 반환 객체에 넣지 않고 함수로 감싼다 — vi.mock 은 파일 최상단으로
// 물리적으로 끌어올려지므로, 바로 참조하면 아래 const 초기화보다 먼저 읽혀 TDZ
// ReferenceError 가 난다(admin-guard.test.ts 의 ensureProfile 패턴과 동일한 회피).
vi.mock("@/lib/admin/audit", () => ({
  recordAudit: (e: unknown) => recordAudit(e),
  withAudit: vi.fn(async (_e: unknown, fn: () => Promise<unknown>) => fn()),
}));

const createUser = vi.fn(async (_input: unknown) => ({
  data: { user: { id: "new-1" } as { id: string } | null },
  error: null as null | Error,
}));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({ auth: { admin: { createUser } } }),
}));

import { inviteUser } from "@/lib/admin/invite";

beforeEach(() => {
  vi.clearAllMocks();
  query.mockResolvedValue({ rows: [] });
  createUser.mockResolvedValue({ data: { user: { id: "new-1" } }, error: null });
  process.env.SUPABASE_URL = "http://supabase";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "svc";
});

describe("inviteUser", () => {
  it("이메일 확인을 건너뛰고 계정을 만든다 — 이 배포는 메일이 실제로 나가지 않는다", async () => {
    await inviteUser("admin-1", "admin@lab.local", { email: "new@lab.local" });
    expect(createUser.mock.calls[0][0]).toMatchObject({ email: "new@lab.local", email_confirm: true });
  });

  it("임시 비밀번호를 돌려주고 프로필을 active 로 만든다", async () => {
    const out = await inviteUser("admin-1", "admin@lab.local", { email: "new@lab.local", displayName: "새 연구원" });
    expect(out.tempPassword).toHaveLength(24);
    expect(out.userId).toBe("new-1");
    const insert = query.mock.calls.find((c) => String(c[0]).includes("insert into platform.profiles"));
    expect(insert?.[1]).toEqual(["new-1", "새 연구원", null]);
  });

  it("만료일을 그대로 넣는다", async () => {
    await inviteUser("admin-1", "admin@lab.local", { email: "temp@lab.local", expiresAt: "2026-12-31T00:00:00Z" });
    const insert = query.mock.calls.find((c) => String(c[0]).includes("insert into platform.profiles"));
    expect(insert?.[1]?.[2]).toBe("2026-12-31T00:00:00Z");
  });

  // 계정을 만든 뒤에는 되돌릴 수 없다 — 시각으로 못 읽는 값은 GoTrue 호출 전에 막는다.
  it.each(["infinity", "yesterday", "not-a-date"])("읽을 수 없는 만료일(%s)이면 계정을 만들기 전에 던진다", async (bad) => {
    await expect(inviteUser("admin-1", "admin@lab.local", { email: "x@lab.local", expiresAt: bad })).rejects.toThrow();
    expect(createUser).not.toHaveBeenCalled();
    expect(recordAudit).not.toHaveBeenCalled();
  });

  // 임시 비밀번호는 화면에 1회만 보여준다. 감사 기록에 남기면 그 자리에서 영구히 샌다.
  it("임시 비밀번호를 감사 기록에 남기지 않는다", async () => {
    const out = await inviteUser("admin-1", "admin@lab.local", { email: "new@lab.local" });
    const dumped = JSON.stringify(recordAudit.mock.calls);
    expect(dumped).not.toContain(out.tempPassword);
  });

  it("GoTrue 가 실패하면 프로필을 만들지 않는다", async () => {
    createUser.mockResolvedValue({ data: { user: null }, error: new Error("duplicate") });
    await expect(inviteUser("admin-1", "admin@lab.local", { email: "dup@lab.local" })).rejects.toThrow("duplicate");
    expect(query.mock.calls.some((c) => String(c[0]).includes("insert into platform.profiles"))).toBe(false);
  });

  // F10 (spec §2.5): 계정 생성 전에 먼저 기록해야 createUser 는 성공했는데 그 뒤가
  // 실패했을 때(GoTrue 계정만 고아로 남는 경우) 그 사실 자체가 감사에 남는다.
  it("createUser 보다 먼저 invite_user_requested 를 기록한다", async () => {
    await inviteUser("admin-1", "admin@lab.local", { email: "new@lab.local" });
    expect(recordAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "invite_user_requested", targetType: "user", targetId: "new@lab.local", detail: { email: "new@lab.local", actorEmail: "admin@lab.local" } }),
    );
    const requestedCallOrder = recordAudit.mock.invocationCallOrder[0];
    const createUserCallOrder = createUser.mock.invocationCallOrder[0];
    expect(requestedCallOrder).toBeLessThan(createUserCallOrder);
  });

  // GoTrue 가 실패해도 선행 기록은 이미 남아 있어야 한다 — 그것이 F10 이 고치려는 것이다.
  it("GoTrue 가 실패해도 선행 기록은 이미 남는다", async () => {
    createUser.mockResolvedValue({ data: { user: null }, error: new Error("duplicate") });
    await inviteUser("admin-1", "admin@lab.local", { email: "dup@lab.local" }).catch(() => {});
    expect(recordAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "invite_user_requested", targetId: "dup@lab.local" }),
    );
  });
});
