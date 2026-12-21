import { describe, it, expect, vi, beforeEach } from "vitest";

const query = vi.fn(async (_sql: string, _params?: unknown[]) => ({ rows: [] as any[] }));
const release = vi.fn();
// 잠금 구간은 pool.connect() 로 받은 연결 하나에서 돈다 — 같은 query 목에 합쳐 호출 순서를 본다.
vi.mock("@/lib/db", () => ({ getPool: () => ({ query, connect: async () => ({ query, release }) }) }));
vi.mock("@/lib/admin/audit", () => ({ withAudit: vi.fn(async (_e: unknown, fn: () => Promise<unknown>) => fn()) }));

import { listUsers, updateUser, AdminGuardError } from "@/lib/admin/users";

beforeEach(() => { query.mockReset(); release.mockClear(); query.mockResolvedValue({ rows: [] }); });

describe("listUsers", () => {
  it("프로필이 없는 사용자도 목록에 남는다", async () => {
    query.mockResolvedValue({
      rows: [
        { id: "u1", email: "a@lab.local", created_at: "2026-01-01T00:00:00Z", role: null, status: null, expires_at: null, display_name: null, has_coder: false },
      ],
    });
    const [row] = await listUsers();
    expect(row.status).toBe("no_profile");
    expect(row.role).toBe("researcher"); // 표시용 기본값
    expect(row.hasCoderIdentity).toBe(false);
  });

  // 이미 저장된 'infinity' 한 행이 목록 전체를 죽이면 안 된다(toISOString 은 Infinity 에서 던진다).
  it.each([
    [Infinity, "1970-01-01T00:00:00.000Z", "expired"], // effectiveStatus 가 이미 닫는 쪽으로 읽는다
    [-Infinity, "1970-01-01T00:00:00.000Z", "expired"],
  ])("expires_at=%s 인 행이 있어도 목록은 살고 의미가 보존된다", async (stored, iso, status) => {
    query.mockResolvedValue({
      rows: [
        { id: "u1", email: "a@lab.local", created_at: "2026-01-01T00:00:00Z", role: "researcher", status: "active", expires_at: stored, display_name: null, has_coder: false },
        { id: "u2", email: "b@lab.local", created_at: "2026-01-02T00:00:00Z", role: "researcher", status: "active", expires_at: null, display_name: null, has_coder: false },
      ],
    });
    const rows = await listUsers();
    expect(rows).toHaveLength(2);
    expect(rows[0].expiresAt).toBe(iso);
    expect(rows[0].status).toBe(status);
  });

  it("만료된 계정은 expired 로 계산된다", async () => {
    query.mockResolvedValue({
      rows: [
        { id: "u1", email: "a@lab.local", created_at: "2026-01-01T00:00:00Z", role: "researcher", status: "active", expires_at: "2026-01-02T00:00:00Z", display_name: null, has_coder: true },
      ],
    });
    expect((await listUsers())[0].status).toBe("expired");
  });

  it("팀 배정을 함께 준다 — 없으면 null", async () => {
    query.mockResolvedValue({
      rows: [
        { id: "u1", email: "a@lab.local", created_at: "2026-01-01T00:00:00Z", role: "researcher", status: "active", expires_at: null, display_name: null, has_coder: true, team: "team-a" },
        { id: "u2", email: "b@lab.local", created_at: "2026-01-01T00:00:00Z", role: "researcher", status: "active", expires_at: null, display_name: null, has_coder: true, team: null },
      ],
    });
    const rows = await listUsers();
    expect(rows.map((r) => r.team)).toEqual(["team-a", null]);
    expect(query.mock.calls[0][0]).toContain("platform.team_membership");
  });
});

type Row = { role: string; status: string | null; expires_at: string | null };
const ADMIN: Row = { role: "admin", status: "active", expires_at: null };

// SQL 로 갈래를 구분하는 가짜 DB. target 은 바깥 사전 읽기, fresh 는 잠금 안에서 다시 읽은 행,
// validAdmins 는 사전 검사에서, lockedValidAdmins 는 잠금 안에서 센 유효 관리자 수다.
function fakeDb(o: { target: Row | null; fresh?: Row | null; validAdmins?: number; lockedValidAdmins?: number }) {
  let locked = false;
  query.mockImplementation(async (sql: string) => {
    if (sql === "begin") return { rows: [] };
    if (sql.includes("pg_advisory_xact_lock")) { locked = true; return { rows: [] }; }
    if (sql.includes("from platform.profiles p")) return { rows: o.target ? [{ ...o.target, coder_user_id: null, email: "t@lab.local" }] : [] };
    if (sql.includes("count(*)")) return { rows: [{ n: locked ? (o.lockedValidAdmins ?? o.validAdmins ?? 2) : (o.validAdmins ?? 2) }] };
    if (sql.includes("select role, status, expires_at from platform.profiles")) {
      const f = o.fresh === undefined ? o.target : o.fresh;
      return { rows: f ? [f] : [] };
    }
    return { rows: [] };
  });
}
const sqls = () => query.mock.calls.map((c) => String(c[0]));
const updated = () => sqls().some((x) => x.includes("update platform.profiles"));
const counted = () => sqls().some((x) => x.includes("count(*)"));

describe("updateUser", () => {
  it("자기 자신은 바꿀 수 없다", async () => {
    const err = await updateUser("u1", "admin@lab.local", "u1", { role: "researcher" }).catch((e) => e);
    expect(err).toBeInstanceOf(AdminGuardError);
    expect(err.code).toBe("self");
    expect(query).not.toHaveBeenCalled();
  });

  it("마지막 관리자를 강등하면 거부한다", async () => {
    fakeDb({ target: ADMIN, validAdmins: 1 });
    const err = await updateUser("u1", "admin@lab.local", "u2", { role: "researcher" }).catch((e) => e);
    expect(err).toBeInstanceOf(AdminGuardError);
    expect(err.code).toBe("last_admin");
    expect(updated()).toBe(false);
  });

  it("마지막 관리자를 정지시켜도 거부한다", async () => {
    fakeDb({ target: ADMIN, validAdmins: 1 });
    await expect(updateUser("u1", "admin@lab.local", "u2", { status: "suspended" })).rejects.toMatchObject({ code: "last_admin" });
  });

  it("관리자가 둘이면 강등이 통과한다 — 잠금 트랜잭션 안에서 쓰고 커밋한다", async () => {
    fakeDb({ target: ADMIN, validAdmins: 2 });
    await updateUser("u1", "admin@lab.local", "u2", { role: "researcher" });
    const q = sqls();
    const iBegin = q.indexOf("begin");
    const iLock = q.findIndex((x) => x.includes("pg_advisory_xact_lock"));
    const iUpdate = q.findIndex((x) => x.includes("update platform.profiles"));
    const iCommit = q.indexOf("commit");
    expect(iBegin).toBeGreaterThanOrEqual(0);
    expect(iLock).toBeGreaterThan(iBegin);
    expect(iUpdate).toBeGreaterThan(iLock);
    expect(iCommit).toBeGreaterThan(iUpdate);
    expect(release).toHaveBeenCalledTimes(1);
  });

  // #12: 두 관리자가 서로를 동시에 강등하면 사전 검사는 둘 다 n=2 를 본다. 권위 있는 판정은 잠금 안이다.
  it("사전 검사는 통과했어도 잠금 안에서 마지막 관리자로 드러나면 쓰지 않고 롤백한다", async () => {
    fakeDb({ target: ADMIN, validAdmins: 2, lockedValidAdmins: 1 });
    const err = await updateUser("u1", "admin@lab.local", "u2", { role: "researcher" }).catch((e) => e);
    expect(err).toBeInstanceOf(AdminGuardError);
    expect(err.code).toBe("last_admin");
    expect(updated()).toBe(false);
    expect(sqls()).toContain("rollback");
    expect(sqls()).not.toContain("commit");
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("잠금을 기다리는 사이 대상이 이미 유효한 관리자가 아니게 됐다면 관리자 수를 줄이지 않으므로 통과한다", async () => {
    fakeDb({ target: ADMIN, fresh: { ...ADMIN, status: "suspended" }, validAdmins: 2, lockedValidAdmins: 1 });
    await updateUser("u1", "admin@lab.local", "u2", { role: "researcher" });
    expect(updated()).toBe(true);
  });

  it("관리자 수를 줄이지 않는 변경은 잠금 트랜잭션을 쓰지 않는다", async () => {
    fakeDb({ target: { role: "researcher", status: "active", expires_at: null } });
    await updateUser("u1", "admin@lab.local", "u2", { role: "admin" });
    expect(sqls()).not.toContain("begin");
    expect(updated()).toBe(true);
  });

  it("만료일만 바꾸는 것은 관리자 수를 건드리지 않는다(대상이 애초에 admin 이 아니면)", async () => {
    fakeDb({ target: { role: "researcher", status: "active", expires_at: null } });
    await updateUser("u1", "admin@lab.local", "u2", { expiresAt: "2026-12-31T00:00:00Z" });
    expect(counted()).toBe(false);
  });

  it("마지막 관리자에게 과거 만료일을 걸면 last_admin 으로 거부된다", async () => {
    fakeDb({ target: ADMIN, validAdmins: 1 });
    const err = await updateUser("u1", "admin@lab.local", "u2", { expiresAt: "2020-01-01T00:00:00Z" }).catch((e) => e);
    expect(err).toBeInstanceOf(AdminGuardError);
    expect(err.code).toBe("last_admin");
  });

  it("관리자가 둘일 때는 과거 만료일 변경도 통과한다", async () => {
    fakeDb({ target: ADMIN, validAdmins: 2 });
    await updateUser("u1", "admin@lab.local", "u2", { expiresAt: "2020-01-01T00:00:00Z" });
    expect(updated()).toBe(true);
  });

  it("마지막 관리자에게 미래 만료일을 거는 것은 통과한다(변경 후에도 여전히 유효한 관리자)", async () => {
    fakeDb({ target: ADMIN });
    await updateUser("u1", "admin@lab.local", "u2", { expiresAt: "2099-01-01T00:00:00Z" });
    expect(counted()).toBe(false);
    expect(updated()).toBe(true);
  });

  it("이미 만료된 관리자에게 무언가를 바꾸는 것은 관리자 수 검사를 돌지 않는다", async () => {
    fakeDb({ target: { role: "admin", status: "active", expires_at: "2020-01-01T00:00:00Z" } });
    await updateUser("u1", "admin@lab.local", "u2", { status: "suspended" });
    expect(counted()).toBe(false);
  });

  it("대상이 없으면 not_found", async () => {
    fakeDb({ target: null });
    const err = await updateUser("u1", "admin@lab.local", "nope", { role: "admin" }).catch((e) => e);
    expect(err).toBeInstanceOf(AdminGuardError);
    expect(err.code).toBe("not_found");
  });
});

import { planCoderSync } from "@/lib/admin/coder-sync";
import type { UpdateUserResult } from "@/lib/admin/users";

// updateUser 의 반환값이 그대로 planCoderSync 의 입력이 되는지 본다. 라우트가 두 조각을
// 잇는 방식이 바뀌면 여기서 깨져야 한다.
const asTarget = (r: UpdateUserResult) => ({
  userId: "u1", email: "a@lab.local", coderUserId: r.coderUserId, status: r.after,
});

describe("updateUser 결과 → 전파 계획", () => {
  it("active 에서 suspended 로 바뀌면 Coder suspend 를 계획한다", () => {
    const r: UpdateUserResult = { coderUserId: "cu1", email: "a@lab.local", before: "active", after: "suspended" };
    expect(planCoderSync([asTarget(r)], [{ id: "cu1", status: "active" }]).actions[0].to).toBe("suspended");
  });

  it("상태가 그대로면 계획이 비어 있다 — role 만 바꾼 경우 Coder 를 건드리지 않는다", () => {
    const r: UpdateUserResult = { coderUserId: "cu1", email: "a@lab.local", before: "active", after: "active" };
    expect(planCoderSync([asTarget(r)], [{ id: "cu1", status: "active" }]).actions).toEqual([]);
  });
});
