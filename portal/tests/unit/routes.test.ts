import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/http", () => ({ userCoder: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createServerSupabase: vi.fn() }));
// 개수 제한·삭제 가능 판정은 순수 함수라 진짜 구현을 쓴다 — 목으로 바꾸면 라우트의 판단을 시험하지 못한다.
vi.mock("@/lib/workspaces", async (importOriginal) => ({
  ...(({ workspaceLimitFor, countsTowardLimit, isDeletable }) => ({ workspaceLimitFor, countsTowardLimit, isDeletable }))(await importOriginal<typeof import("@/lib/workspaces")>()),
  listWorkspaceViews: vi.fn(),
  createFromTemplate: vi.fn(),
  startWorkspace: vi.fn(),
  stopWorkspace: vi.fn(),
  deleteWorkspace: vi.fn(),
  listTemplateOptions: vi.fn(),
  coderBaseForHost: vi.fn((u: string) => u),
}));
vi.mock("@/lib/k8s/client", () => ({ clusterConfig: vi.fn(), makeK8sClient: vi.fn(), K8sError: class extends Error { status = 0 } }));
vi.mock("@/lib/cluster/collect", () => ({ collectCluster: vi.fn() }));
vi.mock("@/lib/admin/audit", () => ({
  withAudit: vi.fn(async (_e: unknown, fn: () => Promise<unknown>) => fn()),
  recordAudit: vi.fn(async (_e: unknown) => {}),
  recordAuditQuietly: vi.fn(async (_e: unknown) => {}),
}));
vi.mock("@/lib/admin/reclaim", () => ({
  attachReclaims: vi.fn(async (items: unknown[]) => ({ items, ok: true })),
  listReclaims: vi.fn(async () => new Map()),
  clearReclaim: vi.fn(async () => {}),
}));
vi.mock("@/lib/jobs/team-roster", () => ({ syncTeamRosterQuietly: vi.fn(async () => ({ ok: true, changed: 0 })) }));
// /api/cluster 는 이제 requireActiveUser() 를 실제로 부른다(F1) — 그 안의 ensureProfile()
// 은 Postgres 를 친다. DB 없이 돌리기 위해 ensureProfile() 만 목으로 바꾸고 effectiveStatus()
// 는 실제 구현을 쓴다(둘 다 원본에서 스프레드).
vi.mock("@/lib/admin/profiles", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/admin/profiles")>()),
  ensureProfile: vi.fn(),
}));

vi.mock("@/lib/workspace-policy", () => ({ syncWorkspacePolicyQuietly: vi.fn(async () => ({ ok: true, changed: 0 })) }));
import { userCoder } from "@/lib/http";
import * as ws from "@/lib/workspaces";
import { CoderError } from "@/lib/coder/client";
import { GET as listGET, POST as listPOST } from "@/app/api/workspaces/route";
import { POST as transPOST } from "@/app/api/workspaces/[id]/transition/route";
import { DELETE as wsDELETE } from "@/app/api/workspaces/[id]/route";
import { withAudit, recordAudit, recordAuditQuietly } from "@/lib/admin/audit";
import { clearReclaim } from "@/lib/admin/reclaim";
import { GET as tplGET } from "@/app/api/templates/route";
import { GET as openGET } from "@/app/api/workspaces/[id]/open/route";
import { createServerSupabase } from "@/lib/supabase/server";
import { POST as logoutPOST } from "@/app/api/logout/route";
import { clusterConfig, makeK8sClient } from "@/lib/k8s/client";
import { collectCluster } from "@/lib/cluster/collect";
import { GET as clusterGET } from "@/app/api/cluster/route";
import { ensureProfile } from "@/lib/admin/profiles";
import { syncTeamRosterQuietly } from "@/lib/jobs/team-roster";
import { syncWorkspacePolicyQuietly } from "@/lib/workspace-policy";

const ctx = { coder: {} as any, baseUrl: "http://coder" };
const UUID = "11111111-1111-1111-1111-111111111111";
const asMock = (fn: unknown) => fn as unknown as ReturnType<typeof vi.fn>;
// 세션이 없는 상태를 실제로 흉내낸다. userCoder() 가 null 을 주는 라우트들은 이제
// userCoderFailureResponse() 로 이유를 다시 확인하므로(spec §3.2), createServerSupabase()
// 가 진짜로 "세션 없음" 을 돌려줘야 401 로 갈라진다 — 그냥 vi.fn() 미구현 값(undefined)
// 이면 requireActiveUser() 내부에서 sb.auth 를 읽다 그대로 죽는다.
const authed = (user: unknown) => ({ auth: { getUser: vi.fn(async () => ({ data: { user } })) } });

beforeEach(() => {
  vi.clearAllMocks();
  // 생성 라우트가 개수를 세려고 목록을 읽는다. 기본은 빈 목록(제한에 걸리지 않음).
  asMock(ws.listWorkspaceViews).mockResolvedValue([]);
});

describe("BFF /api/workspaces", () => {
  it("GET → 401 without session", async () => {
    asMock(userCoder).mockResolvedValue(null);
    asMock(createServerSupabase).mockReturnValue(authed(null));
    expect((await listGET()).status).toBe(401);
  });
  it("GET → 200 with workspaces", async () => {
    asMock(userCoder).mockResolvedValue(ctx);
    asMock(ws.listWorkspaceViews).mockResolvedValue([{ id: "w1" }]);
    const res = await listGET();
    expect(res.status).toBe(200);
    expect((await res.json()).workspaces).toHaveLength(1);
  });
  it("GET → 502 on CoderError", async () => {
    asMock(userCoder).mockResolvedValue(ctx);
    asMock(ws.listWorkspaceViews).mockRejectedValue(new CoderError(500, "boom"));
    expect((await listGET()).status).toBe(502);
  });
  it("POST create → 만들기 직전에 팀 명부를 맞춘다", async () => {
    asMock(userCoder).mockResolvedValue(ctx);
    asMock(ws.createFromTemplate).mockResolvedValue({ id: "w1" });
    const req = new Request("http://x/api/workspaces", { method: "POST", body: JSON.stringify({ templateId: UUID, name: "a" }) });
    expect((await listPOST(req)).status).toBe(201);
    expect(asMock(syncTeamRosterQuietly).mock.invocationCallOrder[0]).toBeLessThan(asMock(ws.createFromTemplate).mock.invocationCallOrder[0]);
  });
  it("POST create → 명부 갱신이 실패해도 생성은 막지 않는다", async () => {
    asMock(userCoder).mockResolvedValue(ctx);
    asMock(syncTeamRosterQuietly).mockResolvedValueOnce({ ok: false, reason: "forbidden" });
    asMock(ws.createFromTemplate).mockResolvedValue({ id: "w1" });
    const req = new Request("http://x/api/workspaces", { method: "POST", body: JSON.stringify({ templateId: UUID, name: "a" }) });
    expect((await listPOST(req)).status).toBe(201);
  });
  it("POST create → 400 when body incomplete", async () => {
    asMock(userCoder).mockResolvedValue(ctx);
    const req = new Request("http://x/api/workspaces", { method: "POST", body: JSON.stringify({}) });
    expect((await listPOST(req)).status).toBe(400);
  });
  it("POST create → 환경을 그대로 서비스에 넘긴다", async () => {
    asMock(userCoder).mockResolvedValue(ctx);
    asMock(ws.createFromTemplate).mockResolvedValue({ id: "w2" });
    const req = new Request("http://x/api/workspaces", { method: "POST", body: JSON.stringify({ templateId: "t", name: "n", environment: "cfd" }) });
    expect((await listPOST(req)).status).toBe(201);
    expect(asMock(ws.createFromTemplate).mock.calls.at(-1)?.[2]).toEqual({ templateId: "t", name: "n", environment: "cfd" });
  });
  it("POST create → 환경이 없으면 null 로 넘긴다(템플릿 기본값)", async () => {
    asMock(userCoder).mockResolvedValue(ctx);
    asMock(ws.createFromTemplate).mockResolvedValue({ id: "w2" });
    const req = new Request("http://x/api/workspaces", { method: "POST", body: JSON.stringify({ templateId: "t", name: "n" }) });
    expect((await listPOST(req)).status).toBe(201);
    expect(asMock(ws.createFromTemplate).mock.calls.at(-1)?.[2]).toEqual({ templateId: "t", name: "n", environment: null });
  });
  it.each([["숫자", 1], ["대문자", "CFD"], ["경로", "../x"], ["빈 문자열", ""], ["객체", { v: "cfd" }]])("POST create → 모양이 틀린 환경(%s)은 400 이고 만들지 않는다", async (_label, environment) => {
    asMock(userCoder).mockResolvedValue(ctx);
    const req = new Request("http://x/api/workspaces", { method: "POST", body: JSON.stringify({ templateId: "t", name: "n", environment }) });
    const res = await listPOST(req);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("invalid_environment");
    expect(ws.createFromTemplate).not.toHaveBeenCalled();
  });
  it("POST create → 201 on success", async () => {
    asMock(userCoder).mockResolvedValue(ctx);
    asMock(ws.createFromTemplate).mockResolvedValue({ id: "w2" });
    const req = new Request("http://x/api/workspaces", { method: "POST", body: JSON.stringify({ templateId: "t", name: "n" }) });
    expect((await listPOST(req)).status).toBe(201);
  });
});

describe("BFF /api/workspaces POST — 관리자가 아니면 2개까지", () => {
  const post = () => listPOST(new Request("http://x/api/workspaces", { method: "POST", body: JSON.stringify({ templateId: "t", name: "n" }) }));
  const wsOf = (...statuses: string[]) => statuses.map((status, i) => ({ id: `w${i}`, status }));

  it("연구원이 이미 2개(정지 포함)면 409 이고 만들지 않는다", async () => {
    asMock(userCoder).mockResolvedValue({ ...ctx, isAdmin: false });
    asMock(ws.listWorkspaceViews).mockResolvedValue(wsOf("running", "stopped"));
    const res = await post();
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("workspace_limit");
    expect(ws.createFromTemplate).not.toHaveBeenCalled();
  });
  it("지우는 중인 것도 센다 — 템플릿이 아직 남은 홈 PVC 로 다시 막기 때문이다", async () => {
    asMock(userCoder).mockResolvedValue({ ...ctx, isAdmin: false });
    asMock(ws.listWorkspaceViews).mockResolvedValue(wsOf("running", "deleting"));
    expect((await post()).status).toBe(409);
  });
  it("삭제가 끝난 것(deleted)은 세지 않는다", async () => {
    asMock(userCoder).mockResolvedValue({ ...ctx, isAdmin: false });
    asMock(ws.listWorkspaceViews).mockResolvedValue(wsOf("running", "deleted"));
    asMock(ws.createFromTemplate).mockResolvedValue({ id: "w9" });
    expect((await post()).status).toBe(201);
  });
  it("같은 사람이 동시에 두 번 만들면 하나만 통과한다", async () => {
    asMock(userCoder).mockResolvedValue({ ...ctx, userId: "same", isAdmin: false });
    const made: { id: string; status: string }[] = [{ id: "w0", status: "running" }];
    asMock(ws.listWorkspaceViews).mockImplementation(async () => [...made]);
    asMock(ws.createFromTemplate).mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 20)); // Coder 호출이 걸리는 동안 다른 요청이 끼어들 틈을 준다
      made.push({ id: `w${made.length}`, status: "pending" });
      return { id: "new" };
    });
    const statuses = (await Promise.all([post(), post()])).map((r) => r.status).sort();
    expect(statuses).toEqual([201, 409]);
    expect(ws.createFromTemplate).toHaveBeenCalledTimes(1);
  });
  it("만들기 전에 면제 명부도 맞춘다", async () => {
    asMock(userCoder).mockResolvedValue({ ...ctx, isAdmin: true });
    asMock(ws.createFromTemplate).mockResolvedValue({ id: "w9" });
    await post();
    expect(asMock(syncWorkspacePolicyQuietly).mock.invocationCallOrder[0]).toBeLessThan(asMock(ws.createFromTemplate).mock.invocationCallOrder[0]);
  });
  it("역할을 모르면(isAdmin 없음) 제한이 걸리는 쪽으로 닫힌다", async () => {
    asMock(userCoder).mockResolvedValue(ctx);
    asMock(ws.listWorkspaceViews).mockResolvedValue(wsOf("stopped", "failed"));
    expect((await post()).status).toBe(409);
  });
  it("목록을 못 읽으면 만들지 않는다(502)", async () => {
    asMock(userCoder).mockResolvedValue({ ...ctx, isAdmin: false });
    asMock(ws.listWorkspaceViews).mockRejectedValue(new CoderError(500, "boom"));
    expect((await post()).status).toBe(502);
    expect(ws.createFromTemplate).not.toHaveBeenCalled();
  });
  it("관리자는 개수와 무관하게 만든다(목록도 읽지 않는다)", async () => {
    asMock(userCoder).mockResolvedValue({ ...ctx, isAdmin: true });
    asMock(ws.createFromTemplate).mockResolvedValue({ id: "w9" });
    expect((await post()).status).toBe(201);
    expect(ws.listWorkspaceViews).not.toHaveBeenCalled();
  });
});

describe("BFF DELETE /api/workspaces/[id] — 본인 워크스페이스 삭제", () => {
  const del = (id = UUID) => wsDELETE(new Request("http://x", { method: "DELETE" }), { params: { id } });

  it("401 without session", async () => {
    asMock(userCoder).mockResolvedValue(null);
    asMock(createServerSupabase).mockReturnValue(authed(null));
    expect((await del()).status).toBe(401);
  });
  it("400 on malformed id", async () => {
    asMock(userCoder).mockResolvedValue(ctx);
    expect((await del("../evil")).status).toBe(400);
  });
  it("자기 목록에 없으면 404 — 남의 것은 못 지운다", async () => {
    asMock(userCoder).mockResolvedValue(ctx);
    asMock(ws.listWorkspaceViews).mockResolvedValue([{ id: "other", status: "stopped", name: "x" }]);
    expect((await del()).status).toBe(404);
    expect(ws.deleteWorkspace).not.toHaveBeenCalled();
  });
  it("실행 중이면 409 — 먼저 정지해야 한다", async () => {
    asMock(userCoder).mockResolvedValue(ctx);
    asMock(ws.listWorkspaceViews).mockResolvedValue([{ id: UUID, status: "running", name: "box" }]);
    expect((await del()).status).toBe(409);
    expect(ws.deleteWorkspace).not.toHaveBeenCalled();
  });
  it("정지된 것은 감사 기록 뒤 지우고 회수 예고를 정리한다", async () => {
    asMock(userCoder).mockResolvedValue({ ...ctx, userId: "u1", email: "a@lab" });
    asMock(ws.listWorkspaceViews).mockResolvedValue([{ id: UUID, status: "stopped", name: "box" }]);
    const res = await del();
    expect(res.status).toBe(200);
    expect(ws.deleteWorkspace).toHaveBeenCalledWith(ctx.coder, UUID);
    expect(asMock(withAudit).mock.calls[0][0]).toMatchObject({ actorUserId: "u1", action: "delete_own_workspace", targetId: UUID, detail: { name: "box", actorEmail: "a@lab" } });
    expect(clearReclaim).toHaveBeenCalledWith(UUID);
  });
  it("Coder 가 거부하면 502", async () => {
    asMock(userCoder).mockResolvedValue(ctx);
    asMock(ws.listWorkspaceViews).mockResolvedValue([{ id: UUID, status: "failed", name: "box" }]);
    asMock(ws.deleteWorkspace).mockRejectedValue(new CoderError(500, "boom"));
    expect((await del()).status).toBe(502);
    expect(clearReclaim).not.toHaveBeenCalled();
  });
});

describe("BFF /api/workspaces/[id]/transition", () => {
  it("→ 401 without session", async () => {
    asMock(userCoder).mockResolvedValue(null);
    asMock(createServerSupabase).mockReturnValue(authed(null));
    const req = new Request("http://x", { method: "POST", body: JSON.stringify({ transition: "start" }) });
    expect((await transPOST(req, { params: { id: UUID } })).status).toBe(401);
  });
  it("→ 400 on malformed workspace id", async () => {
    asMock(userCoder).mockResolvedValue(ctx);
    const req = new Request("http://x", { method: "POST", body: JSON.stringify({ transition: "start" }) });
    expect((await transPOST(req, { params: { id: "../evil" } })).status).toBe(400);
  });
  it("→ 400 on bad transition value", async () => {
    asMock(userCoder).mockResolvedValue(ctx);
    const req = new Request("http://x", { method: "POST", body: JSON.stringify({ transition: "nope" }) });
    expect((await transPOST(req, { params: { id: UUID } })).status).toBe(400);
  });
  it("→ 200 on start", async () => {
    asMock(userCoder).mockResolvedValue(ctx);
    asMock(ws.startWorkspace).mockResolvedValue(undefined);
    const req = new Request("http://x", { method: "POST", body: JSON.stringify({ transition: "start" }) });
    expect((await transPOST(req, { params: { id: UUID } })).status).toBe(200);
    expect(ws.startWorkspace).toHaveBeenCalledWith(ctx.coder, UUID);
  });
  it("→ stop 은 startWorkspace 를 부르지 않는다", async () => {
    asMock(userCoder).mockResolvedValue(ctx);
    asMock(ws.startWorkspace).mockClear();
    asMock(ws.stopWorkspace).mockResolvedValue(undefined);
    const req = new Request("http://x", { method: "POST", body: JSON.stringify({ transition: "stop" }) });
    expect((await transPOST(req, { params: { id: UUID } })).status).toBe(200);
    expect(ws.stopWorkspace).toHaveBeenCalledWith(ctx.coder, UUID);
    expect(ws.startWorkspace).not.toHaveBeenCalled();
  });
});

describe("BFF /api/templates", () => {
  it("→ 401 without session", async () => {
    asMock(userCoder).mockResolvedValue(null);
    asMock(createServerSupabase).mockReturnValue(authed(null));
    expect((await tplGET()).status).toBe(401);
  });
  it("→ 200 with templates", async () => {
    asMock(userCoder).mockResolvedValue(ctx);
    asMock(ws.listTemplateOptions).mockResolvedValue([{ id: "t", name: "n", displayName: "N" }]);
    const res = await tplGET();
    expect(res.status).toBe(200);
    expect((await res.json()).templates).toHaveLength(1);
  });
});

describe("BFF /api/workspaces/[id]/open — Coder 세션 쿠키 심고 리다이렉트", () => {
  it("401 without session", async () => {
    asMock(userCoder).mockResolvedValue(null);
    asMock(createServerSupabase).mockReturnValue(authed(null));
    expect((await openGET(new Request("http://x"), { params: { id: UUID } })).status).toBe(401);
  });

  it("400 on malformed id — 열린 리다이렉트 방지", async () => {
    asMock(userCoder).mockResolvedValue(ctx);
    expect((await openGET(new Request("http://x"), { params: { id: "../evil" } })).status).toBe(400);
  });

  it("404 when the workspace is not the caller's — 남의 것으로 못 넘어간다", async () => {
    asMock(userCoder).mockResolvedValue({ ...ctx, getToken: async () => "tok" });
    asMock(ws.listWorkspaceViews).mockResolvedValue([{ id: "other", url: "http://coder/@a/other" }]);
    expect((await openGET(new Request("http://x"), { params: { id: UUID } })).status).toBe(404);
  });

  it("접속한 Host 로 Coder 를 연다 — 쿠키가 심긴 호스트와 같아야 하므로", async () => {
    asMock(userCoder).mockResolvedValue({ ...ctx, getToken: async () => "tok" });
    asMock(ws.coderBaseForHost).mockReturnValue("http://lab-host:30080");
    asMock(ws.listWorkspaceViews).mockResolvedValue([{ id: UUID, url: "http://lab-host:30080/@a/box" }]);
    const req = new Request("http://x", { headers: { host: "lab-host:4001" } });
    const res = await openGET(req, { params: { id: UUID } });
    expect(ws.coderBaseForHost).toHaveBeenCalledWith("http://coder", "lab-host:4001");
    expect(ws.listWorkspaceViews).toHaveBeenCalledWith(expect.anything(), "http://lab-host:30080");
    expect(res.headers.get("location")).toBe("http://lab-host:30080/@a/box");
  });

  it("302 + coder_session_token 쿠키 + 워크스페이스 URL", async () => {
    asMock(userCoder).mockResolvedValue({ ...ctx, getToken: async () => "tok-abc" });
    asMock(ws.listWorkspaceViews).mockResolvedValue([{ id: UUID, url: "http://coder/@alice/box" }]);
    const res = await openGET(new Request("http://x"), { params: { id: UUID } });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("http://coder/@alice/box");
    const cookie = res.headers.get("set-cookie") ?? "";
    expect(cookie).toContain("coder_session_token=tok-abc");
    expect(cookie).toContain("HttpOnly");
    // Coder 는 tailnet 위 평문 HTTP 라 Secure 를 붙이면 쿠키가 아예 전달되지 않는다.
    expect(cookie).not.toContain("Secure");
    // 세션을 건네는 동작이라 기록을 먼저 남긴다.
    expect(recordAudit).toHaveBeenCalledWith(expect.objectContaining({ action: "open_workspace", targetId: UUID, detail: expect.objectContaining({ via: "tailnet" }) }));
  });

  it("감사 기록을 못 쓰면 세션을 건네지 않는다", async () => {
    asMock(userCoder).mockResolvedValue({ ...ctx, getToken: async () => "tok-abc" });
    asMock(ws.listWorkspaceViews).mockResolvedValue([{ id: UUID, url: "http://coder/@alice/box" }]);
    asMock(recordAudit).mockRejectedValueOnce(new Error("db down"));
    const res = await openGET(new Request("http://x"), { params: { id: UUID } });
    expect(res.status).toBe(500);
    expect(res.headers.get("set-cookie") ?? "").not.toContain("coder_session_token=tok");
  });
});

describe("BFF /api/logout", () => {
  it("supabase 세션을 끊고 /login 으로 보낸다", async () => {
    const signOut = vi.fn(async () => ({ error: null }));
    const user = { id: "u1", email: "r@lab.local" };
    asMock(createServerSupabase).mockReturnValue({ auth: { signOut, getUser: vi.fn(async () => ({ data: { user } })) } });
    const res = await logoutPOST(new Request("http://100.100.1.10:4000/api/logout", { method: "POST", headers: { host: "100.100.1.10:4000" } }));
    expect(signOut).toHaveBeenCalled();
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/login");
    // 누가 나갔는지 감사에 남긴다(2026-10-04 전범위 확대).
    expect(recordAuditQuietly).toHaveBeenCalledWith(expect.objectContaining({ action: "logout", actorUserId: "u1" }));
  });

  it("포털이 심은 Coder 세션 쿠키도 함께 지운다", async () => {
    asMock(createServerSupabase).mockReturnValue({ auth: { signOut: vi.fn(async () => ({ error: null })), getUser: vi.fn(async () => ({ data: { user: null } })) } });
    const cookie = (await logoutPOST(new Request("http://100.100.1.10:4000/api/logout", { method: "POST", headers: { host: "100.100.1.10:4000" } }))).headers.get("set-cookie") ?? "";
    expect(recordAuditQuietly).not.toHaveBeenCalled(); // 세션이 없으면 남길 사람이 없다
    expect(cookie).toContain("coder_session_token=");
    expect(cookie).toMatch(/Max-Age=0/);
  });
});

describe("BFF /api/cluster — 유효 상태까지 검사한다(userCoder() 미사용, F1)", () => {
  const activeProfile = { userId: "u1", role: "researcher" as const, status: "active", expiresAt: null, displayName: null };

  it("401 without session", async () => {
    asMock(createServerSupabase).mockReturnValue(authed(null));
    expect((await clusterGET()).status).toBe(401);
  });

  it("세션은 있어도 유효 상태가 아니면 403 — 정지된 계정의 탭이 폴링을 계속하면 안 된다(F1)", async () => {
    asMock(createServerSupabase).mockReturnValue(authed({ id: "u1", email: "a@b.com" }));
    asMock(ensureProfile).mockResolvedValue({ ...activeProfile, status: "suspended" });
    const res = await clusterGET();
    expect(res.status).toBe(403);
    expect(collectCluster).not.toHaveBeenCalled();
  });

  it("env 가 없으면 503 + 안내 코드 — 설정 누락과 장애를 구분한다", async () => {
    asMock(createServerSupabase).mockReturnValue(authed({ id: "u1", email: "a@b.com" }));
    asMock(ensureProfile).mockResolvedValue(activeProfile);
    asMock(clusterConfig).mockReturnValue(null);
    const res = await clusterGET();
    expect(res.status).toBe(503);
    expect((await res.json()).error).toBe("cluster_not_configured");
  });

  it("정상이면 200 + 스냅샷 — userCoder() 는 호출되지 않는다(Coder 라운드트립 없음)", async () => {
    asMock(createServerSupabase).mockReturnValue(authed({ id: "u1", email: "a@b.com" }));
    asMock(ensureProfile).mockResolvedValue(activeProfile);
    asMock(clusterConfig).mockReturnValue({ apiUrl: "https://k", token: "t", caCert: "c" });
    asMock(makeK8sClient).mockReturnValue({ getJson: vi.fn() });
    asMock(collectCluster).mockResolvedValue({ nodes: [], queues: [], consumers: [], collectedAt: "now", degraded: [] });
    const res = await clusterGET();
    expect(res.status).toBe(200);
    expect((await res.json()).degraded).toEqual([]);
    expect(userCoder).not.toHaveBeenCalled();
  });

  it("토큰 만료(401)는 전용 코드로 — 일반 오류로 뭉개면 원인 찾기가 오래 걸린다", async () => {
    asMock(createServerSupabase).mockReturnValue(authed({ id: "u1", email: "a@b.com" }));
    asMock(ensureProfile).mockResolvedValue(activeProfile);
    asMock(clusterConfig).mockReturnValue({ apiUrl: "https://k", token: "t", caCert: "c" });
    asMock(makeK8sClient).mockReturnValue({ getJson: vi.fn() });
    asMock(collectCluster).mockRejectedValue(Object.assign(new Error("expired"), { name: "K8sError", status: 401 }));
    const res = await clusterGET();
    expect(res.status).toBe(502);
    expect((await res.json()).error).toBe("cluster_token_expired");
  });

  it("오류 응답에 업스트림 원문을 싣지 않고 서버 로그에만 남긴다 — 내부 주소·서비스 계정 이름이 연구원에게 새면 안 된다", async () => {
    asMock(createServerSupabase).mockReturnValue(authed({ id: "u1", email: "a@b.com" }));
    asMock(ensureProfile).mockResolvedValue(activeProfile);
    asMock(clusterConfig).mockReturnValue({ apiUrl: "https://k", token: "t", caCert: "c" });
    asMock(makeK8sClient).mockReturnValue({ getJson: vi.fn() });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      for (const [err, code] of [
        [new Error("connect ECONNREFUSED 100.100.1.10:6443"), "cluster_unreachable"],
        [Object.assign(new Error('nodes is forbidden: User "system:serviceaccount:default:portal-reader" cannot list'), { status: 403 }), "cluster_token_expired"],
      ] as const) {
        asMock(collectCluster).mockRejectedValueOnce(err);
        const res = await clusterGET();
        const body = await res.json();
        expect(res.status).toBe(502);
        expect(body).toEqual({ error: code });
        expect(JSON.stringify(body)).not.toMatch(/ECONNREFUSED|100\.73|serviceaccount/);
        expect(log).toHaveBeenLastCalledWith(expect.stringContaining("[api/cluster]"), err.message);
      }
    } finally {
      log.mockRestore();
    }
  });

  // 2026-09-05 실측: 이 라우트는 cache-control·etag·last-modified 를 하나도 내보내지 않았다.
  // 검증자가 없으면 브라우저는 보통 매번 다시 받아오지만 그건 휴리스틱에 기대는 것이고,
  // 앞단에 리버스프록시가 붙으면 5초 폴링이 통째로 캐시에 먹힐 수 있다. 명시한다.
  it("성공 응답에 no-store 를 명시한다 — 5초 폴링이 캐시에 먹히면 화면이 굳는다", async () => {
    asMock(createServerSupabase).mockReturnValue(authed({ id: "u1", email: "a@b.com" }));
    asMock(ensureProfile).mockResolvedValue(activeProfile);
    asMock(clusterConfig).mockReturnValue({ apiUrl: "https://k", token: "t", caCert: "c" });
    asMock(makeK8sClient).mockReturnValue({ getJson: vi.fn() });
    asMock(collectCluster).mockResolvedValue({ nodes: [], queues: [], consumers: [], collectedAt: "now", degraded: [] });
    expect((await clusterGET()).headers.get("cache-control")).toBe("no-store");
  });

  it("오류 응답도 캐시되면 안 된다 — 복구된 뒤에도 오류 화면이 남는다", async () => {
    asMock(createServerSupabase).mockReturnValue(authed({ id: "u1", email: "a@b.com" }));
    asMock(ensureProfile).mockResolvedValue(activeProfile);
    asMock(clusterConfig).mockReturnValue(null);
    expect((await clusterGET()).headers.get("cache-control")).toBe("no-store");
  });
});

// 업스트림(Coder) 오류 원문은 로그에만 남고 응답에는 코드와 우리가 쓴 문구만 실린다. 이 라우트들은 연구원이 부르고
// 공개 도메인으로도 열려 있다. (/api/cluster 와 같은 규칙)
describe("연구원 라우트는 업스트림 원문을 응답에 싣지 않는다", () => {
  const LEAK = "Get \"http://100.100.1.10:30080/api/v2/users/me\": dial tcp 10.43.0.7:5432 sa=system:serviceaccount:coder:coder";
  const expectNoLeak = (body: unknown) => {
    const text = JSON.stringify(body);
    for (const frag of ["100.73", "10.43", "serviceaccount", "dial tcp"]) expect(text).not.toContain(frag);
  };
  let log: ReturnType<typeof vi.spyOn>;
  beforeEach(() => { log = vi.spyOn(console, "error").mockImplementation(() => {}); });
  afterEach(() => { log.mockRestore(); });
  const loggedLeak = (tag: string) => expect(log).toHaveBeenCalledWith(expect.stringContaining(`[${tag}]`), LEAK);

  it("GET /api/workspaces — 원문은 로그, 응답은 coder_unreachable + 고정 문구", async () => {
    asMock(userCoder).mockResolvedValue(ctx);
    asMock(ws.listWorkspaceViews).mockRejectedValue(new CoderError(502, LEAK));
    const res = await listGET();
    const body = await res.json();
    expect(res.status).toBe(502);
    expect(body).toEqual({ error: "coder_unreachable", detail: expect.stringContaining("워크스페이스 목록") });
    expectNoLeak(body);
    loggedLeak("api/workspaces");
  });
  it("GET /api/workspaces — Coder 가 아닌 오류(DB 등)도 마찬가지", async () => {
    asMock(userCoder).mockResolvedValue(ctx);
    asMock(ws.listWorkspaceViews).mockRejectedValue(new Error(LEAK));
    const res = await listGET();
    expect(res.status).toBe(500);
    expectNoLeak(await res.json());
  });

  const createReq = () => new Request("http://x/api/workspaces", { method: "POST", body: JSON.stringify({ templateId: "t", name: "n" }) });
  it("POST create — 5xx 는 고정 문구, 원문은 로그", async () => {
    asMock(userCoder).mockResolvedValue({ ...ctx, isAdmin: true });
    asMock(ws.createFromTemplate).mockRejectedValue(new CoderError(500, LEAK));
    const res = await listPOST(createReq());
    const body = await res.json();
    expect(res.status).toBe(502);
    expect(body.error).toBe("create_failed");
    expect(body.detail).toContain("워크스페이스를 만들지 못했습니다");
    expectNoLeak(body);
    loggedLeak("api/workspaces");
  });
  it("POST create — Coder 409(이름 중복)의 message 는 연구원이 고칠 수 있으므로 그대로 보여 준다", async () => {
    asMock(userCoder).mockResolvedValue({ ...ctx, isAdmin: true });
    asMock(ws.createFromTemplate).mockRejectedValue(new CoderError(409, 'Workspace with name "box" already exists.'));
    const body = await (await listPOST(createReq())).json();
    expect(body).toEqual({ error: "create_failed", detail: 'Workspace with name "box" already exists.' });
  });
  it("POST create — 일반 Error 는 고정 문구(500)", async () => {
    asMock(userCoder).mockResolvedValue({ ...ctx, isAdmin: true });
    asMock(ws.createFromTemplate).mockRejectedValue(new Error(LEAK));
    const res = await listPOST(createReq());
    expect(res.status).toBe(500);
    expectNoLeak(await res.json());
  });
  it("POST create — 개수 확인 중 Coder 실패는 고정 문구, 우리 한도 문구(workspace_limit)는 그대로", async () => {
    asMock(userCoder).mockResolvedValue({ ...ctx, isAdmin: false });
    asMock(ws.listWorkspaceViews).mockRejectedValueOnce(new CoderError(500, LEAK));
    const res = await listPOST(createReq());
    expect(res.status).toBe(502);
    const body = await res.json();
    expect(body.error).toBe("coder_unreachable");
    expectNoLeak(body);

    asMock(ws.listWorkspaceViews).mockResolvedValue([{ id: "a", status: "running" }, { id: "b", status: "stopped" }]);
    const limited = await (await listPOST(createReq())).json();
    expect(limited.error).toBe("workspace_limit");
    expect(limited.detail).toContain("2개까지");
  });

  it("DELETE /api/workspaces/[id] — 상태 확인·삭제 실패 모두 고정 문구, 우리 must_stop_first 문구는 그대로", async () => {
    const del = () => wsDELETE(new Request("http://x", { method: "DELETE" }), { params: { id: UUID } });
    asMock(userCoder).mockResolvedValue(ctx);
    asMock(ws.listWorkspaceViews).mockRejectedValueOnce(new CoderError(500, LEAK));
    let body = await (await del()).json();
    expect(body.error).toBe("status_check_failed");
    expectNoLeak(body);

    asMock(ws.listWorkspaceViews).mockResolvedValue([{ id: UUID, status: "failed", name: "box" }]);
    asMock(ws.deleteWorkspace).mockRejectedValueOnce(new CoderError(500, LEAK));
    body = await (await del()).json();
    expect(body.error).toBe("delete_failed");
    expectNoLeak(body);

    asMock(ws.listWorkspaceViews).mockResolvedValue([{ id: UUID, status: "running", name: "box" }]);
    expect(await (await del()).json()).toEqual({ error: "must_stop_first", detail: "먼저 정지해야 삭제할 수 있습니다." });
  });

  it("POST transition — 5xx 는 고정 문구, Coder 409(전이 중)의 message 는 통과", async () => {
    asMock(userCoder).mockResolvedValue(ctx);
    const req = () => new Request("http://x", { method: "POST", body: JSON.stringify({ transition: "stop" }) });
    asMock(ws.stopWorkspace).mockRejectedValueOnce(new CoderError(500, LEAK));
    let body = await (await transPOST(req(), { params: { id: UUID } })).json();
    expect(body.error).toBe("transition_failed");
    expectNoLeak(body);
    loggedLeak("api/workspaces/[id]/transition");

    asMock(ws.stopWorkspace).mockRejectedValueOnce(new CoderError(409, "Workspace is already stopping."));
    body = await (await transPOST(req(), { params: { id: UUID } })).json();
    expect(body.detail).toBe("Workspace is already stopping.");
  });

  it("GET /api/templates — 고정 문구", async () => {
    asMock(userCoder).mockResolvedValue(ctx);
    asMock(ws.listTemplateOptions).mockRejectedValue(new CoderError(500, LEAK));
    const res = await tplGET();
    const body = await res.json();
    expect(res.status).toBe(502);
    expect(body).toEqual({ error: "templates_failed", detail: expect.stringContaining("템플릿") });
    expectNoLeak(body);
    loggedLeak("api/templates");
  });

  it("GET /api/workspaces/[id]/open — 고정 문구", async () => {
    asMock(userCoder).mockResolvedValue({ ...ctx, getToken: async () => "tok" });
    asMock(ws.listWorkspaceViews).mockRejectedValue(new CoderError(500, LEAK));
    const res = await openGET(new Request("http://x"), { params: { id: UUID } });
    const body = await res.json();
    expect(res.status).toBe(502);
    expect(body.error).toBe("open_failed");
    expectNoLeak(body);
    loggedLeak("api/workspaces/[id]/open");
  });
});
