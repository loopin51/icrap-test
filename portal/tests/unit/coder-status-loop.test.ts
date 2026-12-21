import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { AdminUserView } from "@/lib/admin/users";

vi.mock("@/lib/admin/users", () => ({ listUsers: vi.fn() }));
vi.mock("@/lib/http", () => ({ adminCoder: vi.fn() }));
vi.mock("@/lib/admin/coder-sync", () => ({ reconcileCoderStatus: vi.fn() }));

import { runCoderStatusSync, SYSTEM_ACTOR, type CoderStatusSyncDeps } from "@/lib/admin/coder-status-loop";

const user = (o: Partial<AdminUserView> = {}): AdminUserView => ({
  userId: "u1", email: "a@lab.local", displayName: null, studentId: null, role: "researcher", status: "expired", rawStatus: "active",
  expiresAt: "2026-01-01T00:00:00.000Z", hasCoderIdentity: true, createdAt: "2026-01-01T00:00:00.000Z",
  coderUserId: "cu1", team: null, ...o,
});

function deps(o: Partial<CoderStatusSyncDeps> = {}): CoderStatusSyncDeps {
  const coder = { listAllUsers: vi.fn(), suspendUser: vi.fn(), activateUser: vi.fn() };
  return {
    listUsers: vi.fn(async () => [user()]),
    reconcile: vi.fn(async () => ({ degraded: [] as string[] })),
    coder: () => coder,
    ...o,
  };
}

describe("runCoderStatusSync", () => {
  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it("전체 사용자를 사람 아닌 주체(actor null)로 맞춘다 — 감사에 루프가 바꿨다고 남게", async () => {
    const d = deps();
    expect(await runCoderStatusSync(d)).toEqual({ ok: true, degraded: [] });
    expect(d.reconcile).toHaveBeenCalledWith(expect.anything(), [user()], null, SYSTEM_ACTOR);
  });

  it("Coder 를 일부 못 맞추면 degraded 로 알린다", async () => {
    const d = deps({ reconcile: vi.fn(async () => ({ degraded: ["coder"] })) });
    expect(await runCoderStatusSync(d)).toEqual({ ok: false, degraded: ["coder"] });
  });

  it("포털 DB 를 못 읽어도 던지지 않는다 — 루프가 죽으면 다음 주기도 없다", async () => {
    const d = deps({ listUsers: vi.fn(async () => { throw new Error("db down"); }) });
    expect(await runCoderStatusSync(d)).toEqual({ ok: false, degraded: ["portal"] });
    expect(d.reconcile).not.toHaveBeenCalled();
  });

  it("reconcile 이 던져도 잡는다", async () => {
    const d = deps({ reconcile: vi.fn(async () => { throw new Error("boom"); }) });
    expect((await runCoderStatusSync(d)).ok).toBe(false);
  });
});
