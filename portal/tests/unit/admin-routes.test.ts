import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/admin/guard", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/admin/guard")>()),
  requireAdmin: vi.fn(),
  requireActiveUser: vi.fn(),
}));
// adminCoder() 가 돌려주는 coder 는 실제 CoderAdminClient 처럼 setTransition 을 진짜로
// 구현해야 한다 — 빈 객체({})를 주면 어떤 호출이든 무조건 던지므로, "정지/삭제가 실제로
// 호출됐는가" 를 검증하는 것 자체가 불가능해진다. vi.mock 팩토리 안에서 바깥 변수를 쓰려면
// vitest 규칙상 이름이 "mock" 으로 시작해야 한다.
const mockSetTransition = vi.fn(async (_id: string, _transition: string) => {});
// F1(I2a): listAllUsers 가 없으면 reconcileCoderStatus 안에서 TypeError 가 나고 catch 로
// 삼켜져 degraded:["coder"] 로 조용히 우회하며 GET 테스트가 "통과" 해 버린다 — 정상 경로가
// 실제로 돌게 기본값을 채운다.
vi.mock("@/lib/http", () => ({
  adminCoder: vi.fn(() => ({
    coder: {
      setTransition: mockSetTransition,
      listAllUsers: vi.fn(async () => []),
      suspendUser: vi.fn(async (_id: string) => {}),
      activateUser: vi.fn(async (_id: string) => {}),
    },
    baseUrl: "http://coder",
  })),
  userCoder: vi.fn(),
}));
vi.mock("@/lib/workspaces", () => ({ listWorkspaceViews: vi.fn(), createFromTemplate: vi.fn() }));
vi.mock("@/lib/admin/users", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/admin/users")>()),
  listUsers: vi.fn(),
  updateUser: vi.fn(),
}));
vi.mock("@/lib/admin/invite", () => ({ inviteUser: vi.fn() }));
vi.mock("@/lib/admin/reset-password", () => ({ resetPassword: vi.fn() }));
vi.mock("@/lib/admin/delete-user", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/admin/delete-user")>()),
  deleteUser: vi.fn(),
}));
// 회수 예고는 DB 를 친다. 여기서는 목록·삭제 라우트가 그것을 제대로 부르는지만 본다(자체 검증은 admin-reclaim.test.ts).
vi.mock("@/lib/admin/reclaim", () => ({
  attachReclaims: vi.fn(async (items: Array<{ id: string }>) => ({ items: items.map((i) => ({ ...i, reclaim: null })), ok: true })),
  listReclaims: vi.fn(async () => new Map()),
  clearReclaim: vi.fn(async () => {}),
}));
vi.mock("@/lib/k8s/client", () => ({ clusterConfig: vi.fn(() => null), makeK8sClient: vi.fn() }));
vi.mock("@/lib/admin/audit", () => ({
  recordAudit: vi.fn(async (_e: unknown) => {}),
  withAudit: vi.fn(async (_e: unknown, fn: () => Promise<unknown>) => fn()),
}));

vi.mock("@/lib/workspace-policy", () => ({ syncWorkspacePolicyQuietly: vi.fn(async () => ({ ok: true, changed: 0 })) }));
import { syncWorkspacePolicyQuietly } from "@/lib/workspace-policy";
import { requireAdmin, requireActiveUser } from "@/lib/admin/guard";
import { adminCoder, userCoder } from "@/lib/http";
import { GET as wsListGET } from "@/app/api/workspaces/route";
import { listUsers, updateUser, AdminGuardError } from "@/lib/admin/users";
import { inviteUser } from "@/lib/admin/invite";
import { resetPassword } from "@/lib/admin/reset-password";
import { deleteUser, DeleteBlockedError } from "@/lib/admin/delete-user";
import { GET as usersGET, POST as usersPOST } from "@/app/api/admin/users/route";
import { PATCH as userPATCH, DELETE as userDELETE } from "@/app/api/admin/users/[id]/route";
import { POST as resetPOST } from "@/app/api/admin/users/[id]/reset-password/route";

const asMock = (fn: unknown) => fn as unknown as ReturnType<typeof vi.fn>;
const OK = { ok: true, userId: "admin-1", email: "admin@lab.local", profile: { role: "admin" } };
const params = (id: string) => ({ params: { id } });

beforeEach(() => {
  vi.clearAllMocks();
  asMock(requireAdmin).mockResolvedValue(OK);
});

// 기존 워크스페이스 라우트도 만료·정지 계정에게 403 을 주어야 한다(spec §3.2 갈래 표).
// 이 라우트들은 userCoder() 만 부르므로 실패 이유를 userCoderFailureResponse 가 알아낸다.
describe("기존 워크스페이스 라우트의 실패 구분", () => {
  it("미인증이면 401", async () => {
    asMock(userCoder).mockResolvedValue(null);
    asMock(requireActiveUser).mockResolvedValue({ ok: false, reason: "unauthenticated" });
    expect((await wsListGET()).status).toBe(401);
  });
  it("만료·정지 계정이면 403", async () => {
    asMock(userCoder).mockResolvedValue(null);
    asMock(requireActiveUser).mockResolvedValue({ ok: false, reason: "inactive" });
    expect((await wsListGET()).status).toBe(403);
  });
  it("경합으로 게이트가 통과해도 요청은 실패한다 — 열어 주는 쪽으로 넘어지지 않는다", async () => {
    asMock(userCoder).mockResolvedValue(null);
    asMock(requireActiveUser).mockResolvedValue({ ok: true, userId: "u1", email: "a@lab.local", profile: {} });
    expect((await wsListGET()).status).toBe(403);
  });
});

describe("게이트", () => {
  it("미인증은 401", async () => {
    asMock(requireAdmin).mockResolvedValue({ ok: false, reason: "unauthenticated" });
    expect((await usersGET()).status).toBe(401);
  });
  it("비관리자는 403", async () => {
    asMock(requireAdmin).mockResolvedValue({ ok: false, reason: "not_admin" });
    expect((await usersGET()).status).toBe(403);
  });
  it("만료·정지 계정은 403", async () => {
    asMock(requireAdmin).mockResolvedValue({ ok: false, reason: "inactive" });
    expect((await usersGET()).status).toBe(403);
  });
});

describe("/api/admin/users", () => {
  it("GET → 200 목록", async () => {
    asMock(listUsers).mockResolvedValue([{ userId: "u1" }]);
    const res = await usersGET();
    expect(res.status).toBe(200);
    expect((await res.json()).users).toHaveLength(1);
  });

  it("POST → 400 이메일 없음", async () => {
    const req = new Request("http://x", { method: "POST", body: JSON.stringify({}) });
    expect((await usersPOST(req)).status).toBe(400);
  });

  it("POST → 201 과 임시 비밀번호", async () => {
    asMock(inviteUser).mockResolvedValue({ userId: "u9", tempPassword: "pw" });
    const req = new Request("http://x", { method: "POST", body: JSON.stringify({ email: "n@lab.local" }) });
    const res = await usersPOST(req);
    expect(res.status).toBe(201);
    expect((await res.json()).tempPassword).toBe("pw");
  });

  // 계정 생성 전에 막아야 한다 — 'infinity' 는 저장돼 목록 전체를 깨고, DB 가 거부하는 값은
  // GoTrue 계정만 남기는 고아를 만든다. PATCH 와 같은 검증이다.
  it.each(["infinity", "-infinity", "yesterday", "epoch", "not-a-date", 123])(
    "POST → 400 파싱 불가 expiresAt(%s) — inviteUser 를 부르지 않는다",
    async (bad) => {
      const req = new Request("http://x", { method: "POST", body: JSON.stringify({ email: "n@lab.local", expiresAt: bad }) });
      expect((await usersPOST(req)).status).toBe(400);
      expect(inviteUser).not.toHaveBeenCalled();
    },
  );

  it("POST → 유효한 expiresAt 은 그대로 넘긴다", async () => {
    asMock(inviteUser).mockResolvedValue({ userId: "u9", tempPassword: "pw" });
    const req = new Request("http://x", { method: "POST", body: JSON.stringify({ email: "n@lab.local", expiresAt: "2026-12-31T00:00:00Z" }) });
    expect((await usersPOST(req)).status).toBe(201);
    expect(asMock(inviteUser).mock.calls[0][2]).toMatchObject({ expiresAt: "2026-12-31T00:00:00Z" });
  });

  it("PATCH → 409 가드 거부", async () => {
    asMock(updateUser).mockRejectedValue(new AdminGuardError("last_admin", "마지막 관리자"));
    const req = new Request("http://x", { method: "PATCH", body: JSON.stringify({ role: "researcher" }) });
    expect((await userPATCH(req, params("u2"))).status).toBe(409);
  });

  it("PATCH role → 개수 제한 면제 명부를 맞춘다(상태 변경만이면 안 부른다)", async () => {
    asMock(updateUser).mockResolvedValue({ coderUserId: null, email: "t@lab.local", before: "active", after: "active" });
    await userPATCH(new Request("http://x", { method: "PATCH", body: JSON.stringify({ role: "admin" }) }), params("u2"));
    expect(syncWorkspacePolicyQuietly).toHaveBeenCalledTimes(1);
    asMock(syncWorkspacePolicyQuietly).mockClear();
    await userPATCH(new Request("http://x", { method: "PATCH", body: JSON.stringify({ status: "suspended" }) }), params("u2"));
    expect(syncWorkspacePolicyQuietly).not.toHaveBeenCalled();
  });

  it("PATCH → 200 성공", async () => {
    asMock(updateUser).mockResolvedValue({
      coderUserId: null, email: "t@lab.local", before: "active", after: "active",
    });
    const req = new Request("http://x", { method: "PATCH", body: JSON.stringify({ status: "suspended" }) });
    expect((await userPATCH(req, params("u2"))).status).toBe(200);
  });

  // F4: 'yesterday'/'epoch'/'-infinity' 는 postgres 는 받아들이지만 JS Date.parse 는 NaN 이
  // 되어 effectiveStatus() 가 "active" 로 새는 우회로였다. 라우트에서 먼저 400 으로 막는다.
  it.each(["yesterday", "epoch", "-infinity", "not-a-date"])(
    "PATCH → 400 파싱 불가 expiresAt(%s) — updateUser 를 부르지 않는다",
    async (bad) => {
      const req = new Request("http://x", { method: "PATCH", body: JSON.stringify({ expiresAt: bad }) });
      const res = await userPATCH(req, params("u2"));
      expect(res.status).toBe(400);
      expect(updateUser).not.toHaveBeenCalled();
    },
  );

  // I2(b): 기존 두 PATCH 성공 테스트는 before===after 라 전파 분기(coderUserId 있고 상태가
  // 바뀐 경우)를 한 번도 타지 않았다 — 그 분기를 직접 덮는다.
  it("PATCH → 상태가 바뀌고 coderUserId 가 있으면 Coder 를 부르고 200 을 준다", async () => {
    asMock(updateUser).mockResolvedValue({
      coderUserId: "c1", email: "t@lab.local", before: "active", after: "suspended",
    });
    const mockSuspend = vi.fn(async (_id: string) => {});
    const mockActivate = vi.fn(async (_id: string) => {});
    asMock(adminCoder).mockReturnValueOnce({
      coder: {
        setTransition: mockSetTransition,
        listAllUsers: vi.fn(async () => [{ id: "c1", status: "active" }]),
        suspendUser: mockSuspend,
        activateUser: mockActivate,
      },
      baseUrl: "http://coder",
    });
    const req = new Request("http://x", { method: "PATCH", body: JSON.stringify({ status: "suspended" }) });
    const res = await userPATCH(req, params("u2"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(mockSuspend).toHaveBeenCalledWith("c1");
    expect(mockActivate).not.toHaveBeenCalled();
  });

  it("PATCH → 전파가 실패하면 프로필 변경은 유지한 채 degraded 를 준다", async () => {
    asMock(updateUser).mockResolvedValue({
      coderUserId: "c1", email: "t@lab.local", before: "active", after: "suspended",
    });
    asMock(adminCoder).mockReturnValueOnce({
      coder: {
        setTransition: mockSetTransition,
        listAllUsers: vi.fn(async () => [{ id: "c1", status: "active" }]),
        suspendUser: vi.fn(async (_id: string) => { throw new Error("coder down"); }),
        activateUser: vi.fn(async (_id: string) => {}),
      },
      baseUrl: "http://coder",
    });
    const req = new Request("http://x", { method: "PATCH", body: JSON.stringify({ status: "suspended" }) });
    const res = await userPATCH(req, params("u2"));
    expect(res.status).toBe(200);
    const body = await res.json();
    // 원문("coder down")은 응답이 아니라 로그로 간다.
    expect(body).toEqual({ ok: true, degraded: ["coder"], detail: expect.stringContaining("Coder") });
    expect(JSON.stringify(body)).not.toContain("coder down");
    expect(updateUser).toHaveBeenCalled();
  });

  it("PATCH → expiresAt: null 은 허용된다(만료 해제)", async () => {
    asMock(updateUser).mockResolvedValue({
      coderUserId: null, email: "t@lab.local", before: "active", after: "active",
    });
    const req = new Request("http://x", { method: "PATCH", body: JSON.stringify({ expiresAt: null }) });
    expect((await userPATCH(req, params("u2"))).status).toBe(200);
  });

  it("DELETE → 409 와 남은 워크스페이스 이름", async () => {
    asMock(deleteUser).mockRejectedValue(new DeleteBlockedError(["box", "lab"]));
    const res = await userDELETE(new Request("http://x", { method: "DELETE" }), params("u2"));
    expect(res.status).toBe(409);
    expect((await res.json()).workspaces).toEqual(["box", "lab"]);
  });
});

describe("/api/admin/users/[id]/reset-password", () => {
  it("미인증은 401", async () => {
    asMock(requireAdmin).mockResolvedValue({ ok: false, reason: "unauthenticated" });
    expect((await resetPOST(new Request("http://x", { method: "POST" }), params("u2"))).status).toBe(401);
  });

  it("비관리자는 403 이고 재설정을 부르지 않는다", async () => {
    asMock(requireAdmin).mockResolvedValue({ ok: false, reason: "not_admin" });
    expect((await resetPOST(new Request("http://x", { method: "POST" }), params("u2"))).status).toBe(403);
    expect(resetPassword).not.toHaveBeenCalled();
  });

  it("200 과 함께 새 임시 비밀번호를 돌려준다", async () => {
    asMock(resetPassword).mockResolvedValue({ tempPassword: "newpw" });
    const res = await resetPOST(new Request("http://x", { method: "POST" }), params("u2"));
    expect(res.status).toBe(200);
    expect((await res.json()).tempPassword).toBe("newpw");
    // 행위자와 대상이 서비스 계층에 그대로 전달돼야 감사에 누가 누구를 바꿨는지 남는다.
    expect(resetPassword).toHaveBeenCalledWith("admin-1", "admin@lab.local", "u2");
  });

  it("가드 거부는 409 로 옮긴다", async () => {
    asMock(resetPassword).mockRejectedValue(new AdminGuardError("self", "자기 비밀번호는 계정 화면에서"));
    const res = await resetPOST(new Request("http://x", { method: "POST" }), params("u2"));
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("self");
  });

  it("그 밖의 실패는 500 이고 본문에 비밀번호가 없다", async () => {
    asMock(resetPassword).mockRejectedValue(new Error("gotrue down"));
    const res = await resetPOST(new Request("http://x", { method: "POST" }), params("u2"));
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("tempPassword");
  });
});

// 관리자 응답도 공개 도메인을 지나간다 — 원문은 로그에만, 응답에는 코드와 고정 문구만. 우리 도메인 메시지는 그대로.
describe("관리자 라우트는 업스트림 원문을 응답에 싣지 않는다", () => {
  const LEAK = 'connect ECONNREFUSED 100.100.1.10:5432 role "postgres.tenant" INSERT INTO platform.profiles';
  const expectNoLeak = (body: unknown) => {
    const text = JSON.stringify(body);
    for (const frag of ["100.100", "ECONNREFUSED", "postgres.tenant", "INSERT INTO", "platform."]) expect(text).not.toContain(frag);
  };
  let log: ReturnType<typeof vi.spyOn>;
  beforeEach(() => { log = vi.spyOn(console, "error").mockImplementation(() => {}); });
  afterEach(() => { log.mockRestore(); });
  const patch = (b: unknown) => userPATCH(new Request("http://x", { method: "PATCH", body: JSON.stringify(b) }), params("u2"));

  it("GET users → list_failed", async () => {
    asMock(listUsers).mockRejectedValue(new Error(LEAK));
    const res = await usersGET();
    const b = await res.json();
    expect(res.status).toBe(500);
    expect(b.error).toBe("list_failed");
    expect(b.detail).toContain("사람 목록");
    expectNoLeak(b);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("[api/admin/users]"), LEAK);
  });

  it("POST invite → email_exists(409)·invite_failed(500) 모두 고정 문구", async () => {
    const post = () => usersPOST(new Request("http://x", { method: "POST", body: JSON.stringify({ email: "n@lab.local" }) }));
    asMock(inviteUser).mockRejectedValueOnce(Object.assign(new Error("A user with this email address has already been registered " + LEAK), { status: 422 }));
    let res = await post();
    let b = await res.json();
    expect(res.status).toBe(409);
    expect(b).toEqual({ error: "email_exists", detail: "이미 있는 이메일입니다." });
    asMock(inviteUser).mockRejectedValueOnce(new Error(LEAK));
    res = await post();
    b = await res.json();
    expect(res.status).toBe(500);
    expect(b.error).toBe("invite_failed");
    expectNoLeak(b);
  });

  it("PATCH → update_failed 는 고정 문구, 우리 AdminGuardError 문구는 그대로", async () => {
    asMock(updateUser).mockRejectedValueOnce(new Error(LEAK));
    let res = await patch({ role: "admin" });
    const b = await res.json();
    expect(res.status).toBe(500);
    expect(b.error).toBe("update_failed");
    expectNoLeak(b);
    asMock(updateUser).mockRejectedValueOnce(new AdminGuardError("last_admin", "마지막 관리자는 강등하거나 정지할 수 없습니다."));
    res = await patch({ role: "researcher" });
    expect(await res.json()).toEqual({ error: "last_admin", detail: "마지막 관리자는 강등하거나 정지할 수 없습니다." });
  });

  it("PATCH → Coder 전파 실패(목록 조회 단계)의 원문도 degraded detail 에 싣지 않는다", async () => {
    asMock(updateUser).mockResolvedValue({ coderUserId: "c1", email: "t@lab.local", before: "active", after: "suspended" });
    asMock(adminCoder).mockReturnValueOnce({
      coder: { setTransition: mockSetTransition, listAllUsers: vi.fn(async () => { throw new Error(LEAK); }), suspendUser: vi.fn(), activateUser: vi.fn() },
      baseUrl: "http://coder",
    });
    const b = await (await patch({ status: "suspended" })).json();
    expect(b).toMatchObject({ ok: true, degraded: ["coder"] });
    expectNoLeak(b);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("[api/admin/users/[id]]"), LEAK);
  });

  it("DELETE user → delete_failed 는 고정 문구, DeleteBlockedError 는 그대로", async () => {
    asMock(deleteUser).mockRejectedValueOnce(new Error(LEAK));
    let res = await userDELETE(new Request("http://x"), params("u2"));
    let b = await res.json();
    expect(res.status).toBe(500);
    expect(b.error).toBe("delete_failed");
    expectNoLeak(b);
    asMock(deleteUser).mockRejectedValueOnce(new DeleteBlockedError(["box"]));
    res = await userDELETE(new Request("http://x"), params("u2"));
    b = await res.json();
    expect(b).toMatchObject({ error: "workspaces_remain", workspaces: ["box"] });
    expect(b.detail).toEqual(expect.any(String));
  });

  it("reset-password → reset_failed 는 고정 문구", async () => {
    asMock(resetPassword).mockRejectedValue(new Error(LEAK));
    const b = await (await resetPOST(new Request("http://x", { method: "POST" }), params("u2"))).json();
    expect(b.error).toBe("reset_failed");
    expectNoLeak(b);
  });
});
