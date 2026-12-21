import { describe, it, expect, vi, beforeEach } from "vitest";

const query = vi.fn(async (_sql: string, _params?: unknown[]) => ({ rows: [] as Record<string, unknown>[] }));
vi.mock("@/lib/db", () => ({ getPool: () => ({ query }) }));

import { listAudit, listAuditActions, parseAuditFilter, toAuditRow, PAGE_SIZE } from "@/lib/admin/audit-list";

const dbRow = (over: Record<string, unknown> = {}) => ({
  id: "42", created_at: new Date("2026-09-18T12:00:00.000Z"), action: "update_user",
  target_type: "user", target_id: "u2", detail: { status: "suspended", actorEmail: "admin@lab.local" },
  actor_user_id: "admin-1", actor_email: "admin@lab.local", ...over,
});

beforeEach(() => { query.mockClear(); query.mockResolvedValue({ rows: [] }); });

describe("toAuditRow", () => {
  it("행위자 이메일은 auth.users 에서 읽는다", () => {
    expect(toAuditRow(dbRow())).toMatchObject({ actorEmail: "admin@lab.local", actorDeleted: false });
  });

  it("계정이 지워져 조인이 비면 detail.actorEmail 로 채우고 삭제됨을 표시한다", () => {
    // audit_log.actor_user_id 는 on delete set null 이다 — 이 폴백이 없으면 관리자를 지우는
    // 순간 그 사람이 남긴 모든 기록의 행위자가 한꺼번에 사라진다.
    const r = toAuditRow(dbRow({ actor_user_id: null, actor_email: null }));
    expect(r).toMatchObject({ actorEmail: "admin@lab.local", actorDeleted: true });
  });

  it("양쪽 다 없으면 null 이다 — 빈 문자열로 뭉개지 않는다", () => {
    const r = toAuditRow(dbRow({ actor_user_id: null, actor_email: null, detail: {} }));
    expect(r.actorEmail).toBeNull();
  });

  it("_failed 로 끝나는 동작을 실패로 표시하고 기본 동작 이름을 함께 준다", () => {
    const r = toAuditRow(dbRow({ action: "delete_user_failed" }));
    expect(r).toMatchObject({ action: "delete_user_failed", baseAction: "delete_user", failed: true });
  });

  it("대상 이름은 detail.email → detail.name 순으로 고른다", () => {
    expect(toAuditRow(dbRow({ detail: { email: "gone@lab.local" } })).targetLabel).toBe("gone@lab.local");
    expect(toAuditRow(dbRow({ detail: { name: "livecheck" } })).targetLabel).toBe("livecheck");
    expect(toAuditRow(dbRow({ detail: {} })).targetLabel).toBeNull();
  });

  it("id 는 문자열로 남긴다 — bigserial 을 number 로 바꾸면 커서가 정밀도를 잃는다", () => {
    expect(toAuditRow(dbRow({ id: "9007199254740993" })).id).toBe("9007199254740993");
  });
});

describe("parseAuditFilter", () => {
  const params = (o: Record<string, string>) => new URLSearchParams(o);

  it("빈 쿼리는 전부 null 이다", () => {
    expect(parseAuditFilter(params({}))).toEqual({ actor: null, action: null, targetType: null, from: null, to: null, before: null });
  });

  it("공백만 있는 값은 필터로 치지 않는다", () => {
    expect(parseAuditFilter(params({ actor: "   " })).actor).toBeNull();
  });

  it("읽을 수 없는 날짜는 버린다 — Postgres 는 'yesterday' 를 받지만 화면은 그것을 못 보여준다", () => {
    expect(parseAuditFilter(params({ from: "yesterday" })).from).toBeNull();
    expect(parseAuditFilter(params({ from: "2026-09-01" })).from).toBe("2026-09-01");
  });

  it("커서는 '<마이크로초 ISO>_<id>' 모양만 받는다 — 그대로 SQL 에 넣지 않는다는 뜻이다", () => {
    expect(parseAuditFilter(params({ before: "2026-09-30T01:02:03.123456Z_42" })).before).toBe("2026-09-30T01:02:03.123456Z_42");
    expect(parseAuditFilter(params({ before: "42" })).before).toBeNull(); // 예전 id 커서
    expect(parseAuditFilter(params({ before: "2026-09-30T01:02:03.123456Z_42; drop table" })).before).toBeNull();
    expect(parseAuditFilter(params({ before: "2026-13-45T01:02:03.123456Z_42" })).before).toBeNull();
  });

  it("대상 종류는 아는 값만 받는다", () => {
    expect(parseAuditFilter(params({ targetType: "user" })).targetType).toBe("user");
    expect(parseAuditFilter(params({ targetType: "pod" })).targetType).toBeNull();
  });
});

describe("listAudit", () => {
  const empty = { actor: null, action: null, targetType: null, from: null, to: null, before: null };

  it("필터가 없으면 조건 없이 최신순으로 한 쪽을 읽는다", async () => {
    await listAudit(empty);
    const [sql, params] = query.mock.calls[0];
    // id 가 아니라 시각 순이다 — Coder 에서 가져온 행은 created_at 이 과거라 id 순서와 다르다.
    expect(sql).toContain("order by a.created_at desc, a.id desc");
    // 다음 쪽이 있는지 알아야 하므로 한 건 더 읽는다.
    expect(params).toEqual([PAGE_SIZE + 1]);
  });

  it("행위자는 부분 일치로 거른다", async () => {
    await listAudit({ ...empty, actor: "wasabi" });
    const [sql, params] = query.mock.calls[0];
    expect(sql).toContain("ilike");
    expect(params).toContain("%wasabi%");
  });

  it("동작 필터는 실패 행까지 함께 잡는다 — 'delete_user' 를 고르면 실패도 봐야 한다", async () => {
    await listAudit({ ...empty, action: "delete_user" });
    const [, params] = query.mock.calls[0];
    expect(params).toContain("delete_user");
    expect(params).toContain("delete_user_failed");
  });

  it("기간과 커서를 모두 매개변수로 넘긴다", async () => {
    await listAudit({ ...empty, from: "2026-09-01", to: "2026-09-30", before: "2026-09-30T01:02:03.123456Z_100" });
    const [sql, params] = query.mock.calls[0];
    expect(sql).toContain("(a.created_at, a.id) <");
    expect(params).toEqual(expect.arrayContaining(["2026-09-01", "2026-09-30T23:59:59.999", "2026-09-30T01:02:03.123456Z", "100"]));
  });

  it("끝 날짜가 날짜만이면 그날 23:59:59 까지 포함한다 — 자정으로 끊으면 그날 기록이 통째로 빠진다", async () => {
    await listAudit({ ...empty, to: "2026-09-18" });
    expect(query.mock.calls[0][1]).toContain("2026-09-18T23:59:59.999");
  });

  it("끝 시각을 분 단위까지 적었으면 그대로 쓴다", async () => {
    await listAudit({ ...empty, to: "2026-09-18T10:00" });
    expect(query.mock.calls[0][1]).toContain("2026-09-18T10:00");
  });

  it("한 쪽을 넘게 읽히면 넘친 행은 버리고 다음 커서를 준다", async () => {
    query.mockResolvedValue({ rows: Array.from({ length: PAGE_SIZE + 1 }, (_, i) => dbRow({ id: String(1000 - i), cursor_ts: "2026-09-30T01:02:03.123456Z" })) });
    const page = await listAudit(empty);
    expect(page.rows).toHaveLength(PAGE_SIZE);
    expect(page.nextCursor).toBe(`2026-09-30T01:02:03.123456Z_${1000 - (PAGE_SIZE - 1)}`);
  });

  it("마지막 쪽이면 다음 커서가 없다", async () => {
    query.mockResolvedValue({ rows: [dbRow()] });
    expect((await listAudit(empty)).nextCursor).toBeNull();
  });
});

describe("listAuditActions", () => {
  it("실제로 쌓인 동작만 DB 에서 읽어 온다 — 목록을 코드에 박으면 새 동작이 필터에서 빠진다", async () => {
    query.mockResolvedValue({ rows: [{ action: "job_submit" }, { action: "update_user" }] });
    expect(await listAuditActions()).toEqual(["job_submit", "update_user"]);
    expect(query.mock.calls[0][0]).toContain("distinct");
  });

  it("실패 행은 목록에 따로 올리지 않는다 — 기본 동작을 고르면 함께 걸린다", async () => {
    query.mockResolvedValue({ rows: [{ action: "delete_user" }] });
    expect(await listAuditActions()).toEqual(["delete_user"]);
    expect(query.mock.calls[0][0]).toContain("_failed");
  });
});
