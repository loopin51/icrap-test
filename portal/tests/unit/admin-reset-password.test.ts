import { describe, it, expect, vi, beforeEach } from "vitest";

const query = vi.fn(async (_sql: string, _params?: unknown[]) => ({ rows: [] as any[] }));
vi.mock("@/lib/db", () => ({ getPool: () => ({ query }) }));

const recordAudit = vi.fn(async (_e: unknown) => {});
const withAudit = vi.fn(async (_e: unknown, fn: () => Promise<unknown>) => fn());
// vi.mock 은 파일 최상단으로 물리적으로 끌어올려지므로 위 const 를 팩터리 안에서 바로
// 참조하면 TDZ ReferenceError 가 난다. 호출 시점에 읽도록 감싼다
// (admin-invite.test.ts·admin-guard.test.ts 와 같은 회피).
vi.mock("@/lib/admin/audit", () => ({
  recordAudit: (e: unknown) => recordAudit(e),
  withAudit: (e: unknown, fn: () => Promise<unknown>) => withAudit(e, fn),
}));

const updateUserById = vi.fn(async (_id: string, _attrs: unknown) => ({
  data: { user: { id: "u2" } as { id: string } | null },
  error: null as null | Error,
}));
vi.mock("@/lib/admin/service-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/admin/service-client")>()),
  serviceClient: () => ({ auth: { admin: { updateUserById: (id: string, a: unknown) => updateUserById(id, a) } } }),
}));

import { resetPassword } from "@/lib/admin/reset-password";
import { AdminGuardError } from "@/lib/admin/users";

beforeEach(() => {
  vi.clearAllMocks();
  query.mockResolvedValue({ rows: [{ email: "target@lab.local" }] });
  updateUserById.mockResolvedValue({ data: { user: { id: "u2" } }, error: null });
});

describe("resetPassword", () => {
  it("새 임시 비밀번호를 돌려주고 GoTrue 에 그 값을 설정한다", async () => {
    const out = await resetPassword("admin-1", "admin@lab.local", "u2");
    expect(out.tempPassword).toHaveLength(24);
    expect(updateUserById).toHaveBeenCalledTimes(1);
    const [id, attrs] = updateUserById.mock.calls[0];
    expect(id).toBe("u2");
    expect((attrs as { password: string }).password).toBe(out.tempPassword);
  });

  // 본인은 /account 로 바꾼다. 이 경로로 자기 것을 바꾸면 화면에 자기 비밀번호가 평문으로 뜬다.
  it("자기 자신은 재설정할 수 없다", async () => {
    const err = await resetPassword("u1", "admin@lab.local", "u1").catch((e) => e);
    expect(err).toBeInstanceOf(AdminGuardError);
    expect(err.code).toBe("self");
    expect(updateUserById).not.toHaveBeenCalled();
  });

  it("대상이 없으면 not_found 이고 GoTrue 를 부르지 않는다", async () => {
    query.mockResolvedValue({ rows: [] });
    const err = await resetPassword("admin-1", "admin@lab.local", "nope").catch((e) => e);
    expect(err).toBeInstanceOf(AdminGuardError);
    expect(err.code).toBe("not_found");
    expect(updateUserById).not.toHaveBeenCalled();
  });

  // spec §2.5 의 다행 모델: 바꾸기 전에 한 줄, 성공하면 확정 행. 실패는 withAudit 이 별도 행으로 남긴다.
  it("비밀번호를 바꾸기 전에 선행 기록을 남긴다", async () => {
    const order: string[] = [];
    recordAudit.mockImplementation(async () => { order.push("audit"); });
    updateUserById.mockImplementation(async () => { order.push("gotrue"); return { data: { user: { id: "u2" } }, error: null }; });
    await resetPassword("admin-1", "admin@lab.local", "u2");
    expect(order[0]).toBe("audit");
    expect(order).toContain("gotrue");
  });

  it("GoTrue 가 실패하면 그 오류를 올린다", async () => {
    updateUserById.mockResolvedValue({ data: { user: null }, error: new Error("gotrue down") });
    await expect(resetPassword("admin-1", "admin@lab.local", "u2")).rejects.toThrow("gotrue down");
  });

  // 임시 비밀번호는 화면에 1회 보여주는 것이 전부다. 감사에 남으면 그 자리에서 영구히 샌다.
  it("임시 비밀번호를 감사 기록에 남기지 않는다", async () => {
    const out = await resetPassword("admin-1", "admin@lab.local", "u2");
    const dumped = JSON.stringify([...recordAudit.mock.calls, ...withAudit.mock.calls]);
    expect(dumped).not.toContain(out.tempPassword);
  });

  it("감사 기록에 대상 이메일과 행위자 이메일을 남긴다", async () => {
    await resetPassword("admin-1", "admin@lab.local", "u2");
    const dumped = JSON.stringify([...recordAudit.mock.calls, ...withAudit.mock.calls]);
    expect(dumped).toContain("target@lab.local");
    expect(dumped).toContain("admin@lab.local");
  });
});
