import { describe, it, expect, vi, beforeEach } from "vitest";

const query = vi.fn(async (_sql: string, _params?: unknown[]) => ({ rows: [] as any[] }));
const release = vi.fn();
vi.mock("@/lib/db", () => ({ getPool: () => ({ query, connect: async () => ({ query, release }) }) }));
vi.mock("@/lib/admin/audit", () => ({
  recordAudit: vi.fn(async (_e: unknown) => {}),
  withAudit: vi.fn(async (_e: unknown, fn: () => Promise<unknown>) => fn()),
}));

const deleteUserApi = vi.fn(async (_id: string) => ({ error: null as null | Error }));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({ auth: { admin: { deleteUser: deleteUserApi } } }),
}));

import { deleteUser, DeleteBlockedError } from "@/lib/admin/delete-user";
import { AdminGuardError } from "@/lib/admin/users";
import { withAudit } from "@/lib/admin/audit";

const coder = {
  listAllWorkspaces: vi.fn(async () => [] as Array<{ id: string; name: string; owner_id: string }>),
  setTransition: vi.fn(async (_id: string, _t: string) => {}),
  suspendUser: vi.fn(async (_id: string) => {}),
};

// SQL 로 갈래를 구분한다. target 은 사전 읽기, fresh 는 잠금 안 재읽기, 숫자는 유효 관리자 수다.
type Target = { role: string; status?: string | null; expires_at?: string | null; coder_user_id?: string | null };
let locked = false;
function fakeDb(o: { target?: Target; fresh?: Target | null; validAdmins?: number; lockedValidAdmins?: number } = {}) {
  const target = { role: "researcher", status: "active", expires_at: null, coder_user_id: "cu1", target_email: "u2@lab.local", ...o.target };
  locked = false;
  query.mockImplementation(async (sql: string) => {
    if (sql.includes("pg_advisory_xact_lock")) { locked = true; return { rows: [] }; }
    if (sql.includes("from platform.profiles p")) return { rows: [target] };
    if (sql.includes("count(*)")) return { rows: [{ n: locked ? (o.lockedValidAdmins ?? o.validAdmins ?? 2) : (o.validAdmins ?? 2) }] };
    if (sql.includes("select role, status, expires_at from platform.profiles")) {
      return { rows: o.fresh === null ? [] : [o.fresh ?? target] };
    }
    return { rows: [] };
  });
}
const sqls = () => query.mock.calls.map((c) => String(c[0]));

beforeEach(() => {
  vi.clearAllMocks();
  fakeDb();
  coder.listAllWorkspaces.mockResolvedValue([]);
  process.env.SUPABASE_URL = "http://supabase";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "svc";
});

describe("deleteUser", () => {
  it("자기 자신은 삭제할 수 없다", async () => {
    const err = await deleteUser("u1", "admin@lab.local", "u1", coder as any).catch((e) => e);
    expect(err).toBeInstanceOf(AdminGuardError);
    expect(err.code).toBe("self");
  });

  it("마지막 관리자는 삭제할 수 없다", async () => {
    fakeDb({ target: { role: "admin" }, validAdmins: 1 });
    const err = await deleteUser("u1", "admin@lab.local", "u2", coder as any).catch((e) => e);
    expect(err).toBeInstanceOf(AdminGuardError);
    expect(err.code).toBe("last_admin");
    expect(deleteUserApi).not.toHaveBeenCalled();
  });

  // #13: updateUser 와 같은 기준("유효한 관리자였는가"). 정지·만료된 admin 은 관리자 수에 들어 있지 않다.
  it.each([
    ["정지된", { status: "suspended", expires_at: null }],
    ["만료된", { status: "active", expires_at: "2020-01-01T00:00:00Z" }],
    ["승인 대기", { status: "pending", expires_at: null }],
  ])("%s admin 은 유효한 관리자가 하나뿐이어도 삭제할 수 있다", async (_label, st) => {
    fakeDb({ target: { role: "admin", ...st }, validAdmins: 1 });
    await deleteUser("u1", "admin@lab.local", "u2", coder as any);
    expect(deleteUserApi).toHaveBeenCalledWith("u2");
  });

  it("유효한 관리자가 둘이면 관리자 삭제가 통과한다 — 잠금 트랜잭션 안에서 지운다", async () => {
    fakeDb({ target: { role: "admin" }, validAdmins: 2 });
    await deleteUser("u1", "admin@lab.local", "u2", coder as any);
    const q = sqls();
    expect(q.indexOf("begin")).toBeGreaterThanOrEqual(0);
    expect(q.findIndex((x) => x.includes("pg_advisory_xact_lock"))).toBeGreaterThan(q.indexOf("begin"));
    expect(q.indexOf("commit")).toBeGreaterThan(q.findIndex((x) => x.includes("pg_advisory_xact_lock")));
    expect(release).toHaveBeenCalledTimes(1);
  });

  // #12: 두 관리자가 서로를 동시에 지우면 사전 검사는 둘 다 n=2 를 본다. 권위 있는 판정은 잠금 안이다.
  it("사전 검사는 통과했어도 잠금 안에서 마지막 관리자로 드러나면 Coder·GoTrue 를 건드리지 않고 롤백한다", async () => {
    fakeDb({ target: { role: "admin" }, validAdmins: 2, lockedValidAdmins: 1 });
    const err = await deleteUser("u1", "admin@lab.local", "u2", coder as any).catch((e) => e);
    expect(err).toBeInstanceOf(AdminGuardError);
    expect(err.code).toBe("last_admin");
    expect(coder.suspendUser).not.toHaveBeenCalled();
    expect(deleteUserApi).not.toHaveBeenCalled();
    expect(sqls()).toContain("rollback");
    expect(sqls()).not.toContain("commit");
  });

  it("잠금 안에서 대상이 이미 사라졌으면 not_found", async () => {
    fakeDb({ target: { role: "admin" }, fresh: null, validAdmins: 2 });
    const err = await deleteUser("u1", "admin@lab.local", "u2", coder as any).catch((e) => e);
    expect(err).toBeInstanceOf(AdminGuardError);
    expect(err.code).toBe("not_found");
    expect(deleteUserApi).not.toHaveBeenCalled();
  });

  // 정지된 워크스페이스도 센다 — PVC 가 Longhorn 용량을 계속 붙들고 있기 때문이다.
  it("워크스페이스가 남아 있으면 거부하고 이름을 알려준다", async () => {
    coder.listAllWorkspaces.mockResolvedValue([
      { id: "w1", name: "box", owner_id: "cu1", latest_build: { status: "stopped" } } as any,
    ]);
    const err = await deleteUser("u1", "admin@lab.local", "u2", coder as any).catch((e) => e);
    expect(err).toBeInstanceOf(DeleteBlockedError);
    expect(err.workspaces).toEqual(["box"]);
    expect(deleteUserApi).not.toHaveBeenCalled();
  });

  // 목록이 잘렸거나 못 읽었으면 "남은 것이 없다" 고 믿고 지우면 안 된다(고아 워크스페이스·PVC).
  it("워크스페이스 목록을 완전히 읽지 못하면 아무것도 지우지 않고 던진다", async () => {
    coder.listAllWorkspaces.mockRejectedValue(new Error("워크스페이스 목록을 끝까지 읽지 못했습니다"));
    await expect(deleteUser("u1", "admin@lab.local", "u2", coder as any)).rejects.toThrow("끝까지 읽지 못했습니다");
    expect(coder.suspendUser).not.toHaveBeenCalled();
    expect(deleteUserApi).not.toHaveBeenCalled();
    expect(withAudit).not.toHaveBeenCalled();
  });

  it("남의 워크스페이스는 세지 않는다", async () => {
    coder.listAllWorkspaces.mockResolvedValue([
      { id: "w1", name: "box", owner_id: "other", latest_build: { status: "running" } } as any,
    ]);
    await deleteUser("u1", "admin@lab.local", "u2", coder as any);
    expect(deleteUserApi).toHaveBeenCalledWith("u2");
  });

  // Coder 사용자를 지우면 빌드 이력이 사라지고 재초대 시 409 복구 경로를 못 쓴다.
  it("Coder 사용자는 삭제하지 않고 비활성화한다", async () => {
    await deleteUser("u1", "admin@lab.local", "u2", coder as any);
    expect(coder.suspendUser).toHaveBeenCalledWith("cu1");
  });

  it("Coder 매핑이 없으면 비활성화를 건너뛴다", async () => {
    fakeDb({ target: { role: "researcher", coder_user_id: null } });
    await deleteUser("u1", "admin@lab.local", "u2", coder as any);
    expect(coder.suspendUser).not.toHaveBeenCalled();
    expect(deleteUserApi).toHaveBeenCalledWith("u2");
  });

  // F9: targetId(uuid)만 남기면 그 행이 사라진 뒤 무엇을 지웠는지 감사 기록이 말할 수
  // 없다. 대상 이메일·coderUserId·행위자 이메일을 detail 에 남긴다.
  it("감사 기록에 대상 이메일·coderUserId·행위자 이메일을 남긴다", async () => {
    await deleteUser("u1", "admin@lab.local", "u2", coder as any);
    expect(withAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "delete_user",
        targetId: "u2",
        detail: { email: "u2@lab.local", coderUserId: "cu1", actorEmail: "admin@lab.local" },
      }),
      expect.anything(),
    );
  });
});
