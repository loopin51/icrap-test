import { describe, it, expect, vi, beforeEach } from "vitest";
import { desiredCoderStatus, planCoderSync, applyCoderSync, reconcileCoderStatus, type SyncTarget } from "@/lib/admin/coder-sync";
import type { AdminUserView } from "@/lib/admin/users";

const audit = vi.hoisted(() => vi.fn(async (_e: unknown) => {}));
vi.mock("@/lib/admin/audit", () => ({ recordAudit: audit }));

const t = (o: Partial<SyncTarget> = {}): SyncTarget => ({
  userId: "u1", email: "a@lab.local", coderUserId: "cu1", status: "active", ...o,
});

describe("desiredCoderStatus", () => {
  it("active 만 Coder active 다", () => {
    expect(desiredCoderStatus("active")).toBe("active");
  });

  it("active 가 아닌 모든 값은 suspended 다 — pending 도 아직 들어오면 안 된다", () => {
    for (const s of ["pending", "suspended", "expired", "no_profile"] as const) {
      expect(desiredCoderStatus(s)).toBe("suspended");
    }
  });
});

describe("planCoderSync", () => {
  it("불일치가 없으면 아무것도 하지 않는다 — 평상시 호출 수는 0 이어야 한다", () => {
    expect(planCoderSync([t()], [{ id: "cu1", status: "active" }])).toEqual({ actions: [], missing: [] });
  });

  it("포털이 만료인데 Coder 가 살아 있으면 suspend 를 계획한다", () => {
    expect(planCoderSync([t({ status: "expired" })], [{ id: "cu1", status: "active" }]).actions).toEqual([
      { userId: "u1", email: "a@lab.local", coderUserId: "cu1", to: "suspended" },
    ]);
  });

  it("포털이 active 인데 Coder 가 정지면 activate 를 계획한다", () => {
    expect(planCoderSync([t()], [{ id: "cu1", status: "suspended" }]).actions).toEqual([
      { userId: "u1", email: "a@lab.local", coderUserId: "cu1", to: "active" },
    ]);
  });

  it("dormant 는 active 가 아니다 — 포털이 active 면 되살린다", () => {
    expect(planCoderSync([t()], [{ id: "cu1", status: "dormant" }]).actions[0].to).toBe("active");
  });

  it("dormant 를 정지로 보지 않는다 — 포털이 정지면 확실히 suspend 한다", () => {
    expect(planCoderSync([t({ status: "suspended" })], [{ id: "cu1", status: "dormant" }]).actions[0].to).toBe("suspended");
  });

  it("Coder 계정이 없는 사용자는 건너뛴다 — 첫 로그인 전이면 정상이고 missing 도 아니다", () => {
    expect(planCoderSync([t({ coderUserId: null })], [])).toEqual({ actions: [], missing: [] });
  });

  // F1: 지워진 계정(또는 200명 상한 밖으로 밀려난 계정)에 쓰기를 시도하지 않는 것은 그대로다.
  // 다만 이제 그 사실이 missing 으로 드러난다 — 조용히 사라지지 않는다.
  it("Coder 목록에 없는 id 는 actions 에서 빠지고 missing 으로 보고된다", () => {
    const result = planCoderSync([t()], [{ id: "cu-other", status: "active" }]);
    expect(result.actions).toEqual([]);
    expect(result.missing).toEqual([t()]);
  });
});

describe("applyCoderSync", () => {
  const coder = () => ({
    suspendUser: vi.fn(async (_id: string) => {}),
    activateUser: vi.fn(async (_id: string) => {}),
  });

  beforeEach(() => audit.mockClear());

  it("계획대로 부르고 감사에 남긴다", async () => {
    const c = coder();
    const out = await applyCoderSync(
      c,
      [{ userId: "u1", email: "a@lab.local", coderUserId: "cu1", to: "suspended" }],
      "reconciled", "admin1", "admin@lab.local",
    );
    expect(c.suspendUser.mock.calls[0][0]).toBe("cu1");
    expect(out).toEqual({ applied: 1, failed: [] });
    expect(audit.mock.calls[0][0]).toMatchObject({
      actorUserId: "admin1",
      action: "coder_status_reconciled",
      targetType: "user",
      targetId: "u1",
    });
  });

  it("origin 이 동작 이름에 실린다 — 버튼을 눌러 생긴 변경과 조정을 구분해야 한다", async () => {
    await applyCoderSync(coder(), [{ userId: "u1", email: "a@lab.local", coderUserId: "cu1", to: "active" }],
      "propagated", "admin1", "admin@lab.local");
    expect(audit.mock.calls[0][0]).toMatchObject({ action: "coder_status_propagated" });
  });

  it("한 사람이 실패해도 나머지는 계속한다", async () => {
    const c = coder();
    c.suspendUser.mockRejectedValueOnce(new Error("boom"));
    const out = await applyCoderSync(
      c,
      [
        { userId: "u1", email: "a@lab.local", coderUserId: "cu1", to: "suspended" },
        { userId: "u2", email: "b@lab.local", coderUserId: "cu2", to: "suspended" },
      ],
      "reconciled", "admin1", "admin@lab.local",
    );
    expect(out.applied).toBe(1);
    expect(out.failed).toEqual([{ coderUserId: "cu1", message: "boom" }]);
    expect(c.suspendUser).toHaveBeenCalledTimes(2);
  });

  it("빈 계획이면 Coder 를 부르지도 감사를 쓰지도 않는다", async () => {
    const c = coder();
    const out = await applyCoderSync(c, [], "reconciled", "admin1", "admin@lab.local");
    expect(out).toEqual({ applied: 0, failed: [] });
    expect(c.suspendUser).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });
});

const view = (o: Partial<AdminUserView> = {}): AdminUserView => ({
  userId: "u1", email: "a@lab.local", displayName: null, studentId: null, role: "researcher",
  status: "active", rawStatus: "active", expiresAt: null, hasCoderIdentity: true,
  createdAt: "2026-01-01T00:00:00.000Z", coderUserId: "cu1", team: null, ...o,
});

describe("reconcileCoderStatus", () => {
  beforeEach(() => audit.mockClear());

  it("불일치가 없으면 Coder 쓰기가 0 이다", async () => {
    const c = {
      listAllUsers: vi.fn(async () => [{ id: "cu1", status: "active" }]),
      suspendUser: vi.fn(async (_id: string) => {}),
      activateUser: vi.fn(async (_id: string) => {}),
    };
    const out = await reconcileCoderStatus(c, [view()], "admin1", "admin@lab.local");
    expect(out.degraded).toEqual([]);
    expect(c.suspendUser).not.toHaveBeenCalled();
    expect(c.activateUser).not.toHaveBeenCalled();
  });

  it("만료된 사용자를 정지시킨다 — 크론 없이 여기서 반영된다", async () => {
    const c = {
      listAllUsers: vi.fn(async () => [{ id: "cu1", status: "active" }]),
      suspendUser: vi.fn(async (_id: string) => {}),
      activateUser: vi.fn(async (_id: string) => {}),
    };
    await reconcileCoderStatus(c, [view({ status: "expired" })], "admin1", "admin@lab.local");
    expect(c.suspendUser.mock.calls[0][0]).toBe("cu1");
  });

  it("Coder 조회가 실패해도 목록은 살고 degraded 만 표시된다", async () => {
    const c = {
      listAllUsers: vi.fn(async () => { throw new Error("down"); }),
      suspendUser: vi.fn(async (_id: string) => {}),
      activateUser: vi.fn(async (_id: string) => {}),
    };
    const out = await reconcileCoderStatus(c, [view({ status: "expired" })], "admin1", "admin@lab.local");
    expect(out.degraded).toEqual(["coder"]);
    expect(c.suspendUser).not.toHaveBeenCalled();
  });

  it("개별 전파 실패도 degraded 로 표시된다", async () => {
    const c = {
      listAllUsers: vi.fn(async () => [{ id: "cu1", status: "active" }]),
      suspendUser: vi.fn(async (_id: string) => { throw new Error("boom"); }),
      activateUser: vi.fn(async (_id: string) => {}),
    };
    const out = await reconcileCoderStatus(c, [view({ status: "expired" })], "admin1", "admin@lab.local");
    expect(out.degraded).toEqual(["coder"]);
  });

  // F1: listAllUsers 는 limit=200 이라, coderUserId 가 있는데 목록에 없는 사람이 생길 수
  // 있다(지워졌거나 200명 상한 밖). 조용히 넘어가면 그 사람의 정지가 아무 표시 없이 안
  // 먹는다 — degraded 로 드러나고 감사에 남아야 한다.
  it("coderUserId 가 있는데 Coder 목록에 없으면 degraded 로 표시되고 감사에 남는다", async () => {
    const c = {
      listAllUsers: vi.fn(async () => [] as Array<{ id: string; status: string }>),
      suspendUser: vi.fn(async (_id: string) => {}),
      activateUser: vi.fn(async (_id: string) => {}),
    };
    const out = await reconcileCoderStatus(c, [view({ status: "expired", coderUserId: "cu-gone" })], "admin1", "admin@lab.local");
    expect(out.degraded).toEqual(["coder"]);
    expect(c.suspendUser).not.toHaveBeenCalled();
    expect(audit.mock.calls[0][0]).toMatchObject({
      actorUserId: "admin1",
      action: "coder_status_reconcile_missing",
      targetType: "user",
      targetId: "u1",
      detail: { coderUserId: "cu-gone" },
    });
  });
});
