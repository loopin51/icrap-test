import { describe, it, expect, vi, beforeEach } from "vitest";

const query = vi.fn(async (_sql: string, _params?: unknown[]) => ({ rows: [] as any[] }));
vi.mock("@/lib/db", () => ({ getPool: () => ({ query }) }));

const withAudit = vi.fn(async (_e: unknown, fn: () => Promise<unknown>) => fn());
vi.mock("@/lib/admin/audit", () => ({
  withAudit: (e: unknown, fn: () => Promise<unknown>) => withAudit(e, fn),
}));

const createUser = vi.fn(async (_input: unknown) => ({
  data: { user: { id: "new-1" } as { id: string } | null },
  error: null as null | (Error & { code?: string }),
}));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({ auth: { admin: { createUser } } }),
}));

import { selfSignup, PENDING_LIMIT, submitSignupDetails, needsSignupDetails } from "@/lib/signup";

const input = { email: " New@Lab.Local ", password: "correct-horse-battery", displayName: " 김연구 ", studentId: " 2026123456 " };
const profileInsert = () => query.mock.calls.find((c) => String(c[0]).includes("insert into platform.profiles"));
const authError = (message: string, code?: string) => Object.assign(new Error(message), { code });

beforeEach(() => {
  vi.clearAllMocks();
  query.mockImplementation(async (sql: string) => ({ rows: sql.includes("count(*)") ? [{ n: 0 }] : [] }));
  createUser.mockResolvedValue({ data: { user: { id: "new-1" } }, error: null });
  process.env.SUPABASE_URL = "http://supabase";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "svc";
  delete process.env.PORTAL_ADMIN_EMAILS;
});

describe("selfSignup", () => {
  it("확인 메일 없이 계정을 만든다 — 이 배포는 메일이 실제로 나가지 않는다", async () => {
    await expect(selfSignup(input)).resolves.toEqual({ ok: true });
    expect(createUser.mock.calls[0][0]).toEqual({ email: "new@lab.local", password: input.password, email_confirm: true, app_metadata: { self_signup: true } });
  });

  // 기본값이 바뀌어도 자가 가입이 조용히 active 가 되면 안 된다 — 승인이 이 기능의 전부다.
  it("프로필을 pending 으로 명시해 넣고 이름과 학번을 남긴다", async () => {
    await selfSignup(input);
    const [sql, params] = profileInsert()!;
    expect(sql).toContain("'pending'");
    expect(params).toEqual(["new-1", "김연구", "2026123456"]);
  });

  it("GitHub 가입과 같은 감사 동작을 provider=email 로 남기고, 비밀번호는 남기지 않는다", async () => {
    await selfSignup(input);
    expect(withAudit.mock.calls[0][0]).toMatchObject({
      action: "self_signup_pending",
      targetId: "new-1",
      detail: { email: "new@lab.local", provider: "email", name: "김연구", studentId: "2026123456" },
    });
    expect(JSON.stringify(withAudit.mock.calls)).not.toContain(input.password);
  });

  // 소유 증명이 없는 경로다 — 씨앗 이메일을 먼저 신청하면 첫 로그인의 씨앗 승격으로 관리자가 된다.
  it("씨앗 관리자 이메일은 계정을 만들지 않고, 이미 있는 이메일과 같은 응답을 준다", async () => {
    process.env.PORTAL_ADMIN_EMAILS = "other@lab.local, NEW@lab.local";
    await expect(selfSignup(input)).resolves.toEqual({ ok: true });
    expect(createUser).not.toHaveBeenCalled();
    expect(profileInsert()).toBeUndefined();
  });

  it.each([
    [{ ...input, email: "not-an-email" }, "이메일"],
    [{ ...input, displayName: "  " }, "이름"],
    [{ ...input, studentId: "  " }, "학번을 입력"],
    [{ ...input, studentId: "12" }, "4~20자"],
    [{ ...input, studentId: "2026 1234" }, "4~20자"],
    [{ ...input, studentId: "1".repeat(21) }, "4~20자"],
    [{ ...input, studentId: "<script>" }, "4~20자"],
    [{ ...input, password: "short" }, "12자"],
    [{ ...input, password: "가".repeat(25) }, "너무 깁니다"],
  ])("입력이 잘못되면 계정을 만들지 않는다 (%#)", async (bad, msg) => {
    const out = await selfSignup(bad);
    expect(out.ok).toBe(false);
    expect(!out.ok && out.error).toContain(msg);
    expect(createUser).not.toHaveBeenCalled();
  });

  // 관리 API 는 GoTrue 가입 레이트 리밋을 거치지 않는다 — 쌓이는 양을 여기서 막는다.
  it("승인 대기가 상한에 닿으면 받지 않는다", async () => {
    query.mockImplementation(async () => ({ rows: [{ n: PENDING_LIMIT }] }));
    const out = await selfSignup(input);
    expect(out.ok).toBe(false);
    expect(createUser).not.toHaveBeenCalled();
  });

  it("이미 있는 이메일도 성공과 같은 응답이고, 프로필은 건드리지 않는다", async () => {
    createUser.mockResolvedValue({ data: { user: null }, error: authError("A user with this email address has already been registered", "email_exists") });
    await expect(selfSignup(input)).resolves.toEqual({ ok: true });
    expect(profileInsert()).toBeUndefined();
  });

  it("GoTrue 의 다른 오류는 원문 없이 일반 문구로 알린다", async () => {
    createUser.mockResolvedValue({ data: { user: null }, error: authError("connect ECONNREFUSED supabase-kong:8000") });
    const out = await selfSignup(input);
    expect(out).toEqual({ ok: false, error: expect.not.stringContaining("supabase-kong") });
  });

  // 계정은 이미 생겼다. 첫 로그인의 ensureProfile 이 기본값(pending)으로 행을 만든다.
  it("프로필 기록이 실패해도 신청은 접수된 것으로 답한다", async () => {
    withAudit.mockRejectedValueOnce(new Error("db down"));
    await expect(selfSignup(input)).resolves.toEqual({ ok: true });
  });
});

describe("submitSignupDetails (GitHub 가입의 이름·학번)", () => {
  const user = { id: "gh-1", email: "gh@lab.local" };
  const update = () => query.mock.calls.find((c) => String(c[0]).includes("update platform.profiles"));

  it("승인 대기 행에만 이름과 학번을 쓰고 감사를 먼저 남긴다", async () => {
    query.mockImplementation(async () => ({ rows: [], rowCount: 1 }) as never);
    await expect(submitSignupDetails(user, { displayName: " 박깃헙 ", studentId: "B-2026-01" })).resolves.toEqual({ ok: true });
    const [sql, params] = update()!;
    expect(sql).toContain("status = 'pending'");
    expect(params).toEqual(["gh-1", "박깃헙", "B-2026-01"]);
    expect(withAudit.mock.calls[0][0]).toMatchObject({
      action: "signup_details_submitted", targetId: "gh-1", detail: { name: "박깃헙", studentId: "B-2026-01", actorEmail: "gh@lab.local" },
    });
  });

  // 승인된 뒤에 학번을 바꾸면 관리자가 확인한 사람과 달라질 수 있다.
  it("승인 대기가 아니면(바뀐 행 0) 저장하지 않았다고 알린다", async () => {
    query.mockImplementation(async () => ({ rows: [], rowCount: 0 }) as never);
    const out = await submitSignupDetails(user, { displayName: "박깃헙", studentId: "20261234" });
    expect(out.ok).toBe(false);
  });

  it("잘못된 학번은 DB 를 건드리지 않는다", async () => {
    const out = await submitSignupDetails(user, { displayName: "박깃헙", studentId: "12" });
    expect(out.ok).toBe(false);
    expect(update()).toBeUndefined();
    expect(withAudit).not.toHaveBeenCalled();
  });
});

describe("needsSignupDetails", () => {
  it.each([
    [{ status: "pending", displayName: null, studentId: null }, true],
    [{ status: "pending", displayName: "김", studentId: null }, true],
    [{ status: "pending", displayName: "김", studentId: undefined }, true],
    [{ status: "pending", displayName: "김", studentId: "20261234" }, false],
    // 관리자 초대·씨앗 관리자·기존 사용자는 학번이 없어도 막지 않는다.
    [{ status: "active", displayName: null, studentId: null }, false],
    [{ status: "suspended", displayName: null, studentId: null }, false],
  ])("%o → %s", (p, want) => {
    expect(needsSignupDetails(p)).toBe(want);
  });
});
