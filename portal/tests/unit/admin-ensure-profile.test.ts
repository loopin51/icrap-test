import { describe, it, expect, vi, beforeEach } from "vitest";

const query = vi.fn(async (_sql: string, _params?: unknown[]) => ({ rows: [] as Record<string, unknown>[] }));
vi.mock("@/lib/db", () => ({ getPool: () => ({ query }) }));
let seedEmails: string[] = [];
vi.mock("@/lib/env", () => ({ adminEmails: () => seedEmails }));

import { ensureProfile } from "@/lib/admin/profiles";

const PROFILE_ROW = { user_id: "u1", role: "researcher", status: "pending", expires_at: null, display_name: null };

// SQL 문자열로 갈래를 구분하는 가짜 DB. exists=false 면 "프로필 행 없음" 을 흉내낸다.
function fakeDb(opts: { exists: boolean }) {
  query.mockImplementation(async (sql: string) => {
    if (sql.includes("select 1 from platform.profiles")) return { rows: opts.exists ? [{ one: 1 }] : [] };
    if (sql.includes("select user_id, role, status")) return { rows: [PROFILE_ROW] };
    return { rows: [] };
  });
}
const sqls = () => query.mock.calls.map((c) => c[0]);
const auditParams = () => {
  const i = sqls().findIndex((s) => s.includes("insert into platform.audit_log"));
  return i < 0 ? null : (query.mock.calls[i][1] as unknown[]);
};

beforeEach(() => { query.mockReset(); seedEmails = []; });

describe("ensureProfile — 일반 분기(자가 가입)", () => {
  it("행이 이미 있으면 쓰기를 시도하지 않는다 — /api/cluster 5초 폴링 경로라 매번 insert 하면 안 된다", async () => {
    fakeDb({ exists: true });
    await ensureProfile("u1", "a@lab.local", "email");
    expect(sqls().some((s) => s.includes("insert into"))).toBe(false);
  });

  it("행이 없으면 감사 기록을 먼저 쓰고 프로필을 넣는다", async () => {
    fakeDb({ exists: false });
    await ensureProfile("u1", "a@lab.local", "github");
    const auditIdx = sqls().findIndex((s) => s.includes("insert into platform.audit_log"));
    const insertIdx = sqls().findIndex((s) => s.includes("insert into platform.profiles"));
    expect(auditIdx).toBeGreaterThanOrEqual(0);
    expect(insertIdx).toBeGreaterThan(auditIdx);
    const params = auditParams()!;
    expect(params[0]).toBe("u1");
    expect(params[1]).toBe("self_signup_pending");
    expect(params[2]).toBe("user");
    expect(params[3]).toBe("u1");
    expect(JSON.parse(params[4] as string)).toEqual({ email: "a@lab.local", actorEmail: "a@lab.local", provider: "github" });
  });

  it("insert 는 status 를 지정하지 않는다 — 컬럼 기본값(pending)이 곧 심사 여부다", async () => {
    fakeDb({ exists: false });
    await ensureProfile("u1", "a@lab.local", "github");
    const insert = sqls().find((s) => s.includes("insert into platform.profiles"))!;
    expect(insert).not.toMatch(/status/);
  });

  it("provider 를 모르면 unknown 으로 남긴다", async () => {
    fakeDb({ exists: false });
    await ensureProfile("u1", "a@lab.local");
    expect(JSON.parse(auditParams()![4] as string).provider).toBe("unknown");
  });

  it("감사 기록에 실패하면 프로필을 만들지 않는다", async () => {
    fakeDb({ exists: false });
    const base = query.getMockImplementation()!;
    query.mockImplementation(async (sql: string, params?: unknown[]) => {
      if (sql.includes("insert into platform.audit_log")) throw new Error("db down");
      return base(sql, params);
    });
    await expect(ensureProfile("u1", "a@lab.local", "github")).rejects.toThrow("db down");
    expect(sqls().some((s) => s.includes("insert into platform.profiles"))).toBe(false);
  });
});

describe("ensureProfile — 씨앗 관리자 분기", () => {
  it("씨앗 관리자의 첫 로그인은 self_signup_pending 을 남기지 않는다 — 심사 대상이 아니다", async () => {
    seedEmails = ["boss@lab.local"];
    query.mockImplementation(async (sql: string) => {
      if (sql.includes("select role, status, expires_at")) return { rows: [] };
      if (sql.includes("select user_id, role, status")) return { rows: [{ ...PROFILE_ROW, role: "admin", status: "active" }] };
      return { rows: [] };
    });
    await ensureProfile("u1", "boss@lab.local", "github");
    expect(sqls().some((s) => s.includes("platform.audit_log"))).toBe(false);
  });
});

describe("ensureProfile — 비유한 expires_at", () => {
  it("저장된 Infinity 는 던지지 않는다 — 게이트가 예외로 닫히지 않고 effectiveStatus 가 expired 로 판정한다", async () => {
    query.mockImplementation(async (sql: string) => {
      if (sql.includes("select 1 from platform.profiles")) return { rows: [{ one: 1 }] };
      if (sql.includes("select user_id, role, status")) return { rows: [{ ...PROFILE_ROW, status: "active", expires_at: Infinity }] };
      return { rows: [] };
    });
    expect((await ensureProfile("u1", "a@lab.local")).expiresAt).toBe("1970-01-01T00:00:00.000Z");
  });
});

describe("ensureProfile — 소유 증명 없는 가입(self_signup 표식)은 씨앗이 아니다", () => {
  it("씨앗 이메일이어도 표식이 있으면 승격하지 않고 pending 으로 둔다", async () => {
    seedEmails = ["boss@lab.local"];
    fakeDb({ exists: false });
    await ensureProfile("u1", "boss@lab.local", "email", { self_signup: true });
    const insert = sqls().find((s) => s.includes("insert into platform.profiles"))!;
    expect(insert).not.toMatch(/admin/);
    expect(sqls().some((s) => s.includes("do update set role"))).toBe(false);
    expect(auditParams()![1]).toBe("self_signup_pending");
  });

  it("이미 pending 인 표식 계정은 씨앗 이메일이어도 쓰기를 시도하지 않는다", async () => {
    seedEmails = ["boss@lab.local"];
    fakeDb({ exists: true });
    await ensureProfile("u1", "boss@lab.local", "email", { self_signup: true });
    expect(sqls().some((s) => s.includes("insert into"))).toBe(false);
  });

  it("표식이 없으면(GitHub·초대·관리자가 직접 만든 계정) 씨앗 승격이 그대로 돈다", async () => {
    seedEmails = ["boss@lab.local"];
    query.mockImplementation(async (sql: string) => {
      if (sql.includes("select role, status, expires_at")) return { rows: [] };
      if (sql.includes("select user_id, role, status")) return { rows: [{ ...PROFILE_ROW, role: "admin", status: "active" }] };
      return { rows: [] };
    });
    await ensureProfile("u1", "boss@lab.local", "github", { provider: "github" } as never);
    expect(sqls().some((s) => s.includes("do update set role = 'admin'"))).toBe(true);
  });
});
