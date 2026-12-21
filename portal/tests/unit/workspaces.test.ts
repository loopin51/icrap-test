import { describe, it, expect, vi } from "vitest";
import { showsUpdateOnStartHint, listWorkspaceViews, startWorkspace, stopWorkspace, createFromTemplate, hasPendingTransition, coderBaseForHost, statusBadgeVariant } from "@/lib/workspaces";

const coder = (over: Record<string, unknown> = {}) => ({
  listMyWorkspaces: vi.fn(async () => [
    { id: "w1", name: "box", owner_name: "alice", template_name: "cpu-devbox", latest_build: { status: "running", transition: "start" } },
  ]),
  setTransition: vi.fn(async () => {}),
  createWorkspace: vi.fn(async () => ({ id: "w2", name: "new", owner_name: "alice", template_name: "cpu-devbox", latest_build: { status: "pending", transition: "start" } })),
  ...over,
}) as any;

describe("workspaces service", () => {
  it("maps Coder workspaces to views with access URL", async () => {
    const views = await listWorkspaceViews(coder(), "http://coder");
    expect(views[0]).toMatchObject({ id: "w1", name: "box", status: "running", templateName: "cpu-devbox", url: "http://coder/@alice/box" });
  });

  it("passes through Coder transitional statuses (starting/stopping/canceling)", async () => {
    const c = coder({ listMyWorkspaces: vi.fn(async () => [
      { id: "a", name: "a", owner_name: "u", template_name: "t", latest_build: { status: "starting", transition: "start" } },
      { id: "b", name: "b", owner_name: "u", template_name: "t", latest_build: { status: "stopping", transition: "stop" } },
      { id: "c", name: "c", owner_name: "u", template_name: "t", latest_build: { status: "canceling", transition: "stop" } },
    ]) });
    expect((await listWorkspaceViews(c, "http://coder")).map((v) => v.status)).toEqual(["starting", "stopping", "canceling"]);
  });

  it("normalizes truly-unexpected status to 'unknown'", async () => {
    const c = coder({ listMyWorkspaces: vi.fn(async () => [{ id: "w", name: "n", owner_name: "a", template_name: "t", latest_build: { status: "bogus", transition: "stop" } }]) });
    expect((await listWorkspaceViews(c, "http://coder"))[0].status).toBe("unknown");
  });

  it("startWorkspace pins the start build to the template's active version (looked up once)", async () => {
    const c = coder({ getWorkspace: vi.fn(async () => ({ id: "w1", template_active_version_id: "v-active" })) });
    await startWorkspace(c, "w1");
    expect(c.getWorkspace).toHaveBeenCalledTimes(1);
    expect(c.setTransition).toHaveBeenCalledWith("w1", "start", { templateVersionId: "v-active" });
  });

  it("startWorkspace uses a known active version without another Coder read", async () => {
    const c = coder({ getWorkspace: vi.fn() });
    await startWorkspace(c, "w1", "v-known");
    expect(c.getWorkspace).not.toHaveBeenCalled();
    expect(c.setTransition).toHaveBeenCalledWith("w1", "start", { templateVersionId: "v-known" });
  });

  it("startWorkspace falls back to a plain start when the active version is missing", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const c = coder({ getWorkspace: vi.fn(async () => ({ id: "w1" })) });
    await startWorkspace(c, "w1");
    expect(c.setTransition).toHaveBeenCalledWith("w1", "start");
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("startWorkspace falls back to a plain start when the lookup fails (and logs)", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const c = coder({ getWorkspace: vi.fn(async () => { throw new Error("boom"); }) });
    await startWorkspace(c, "w1");
    expect(c.setTransition).toHaveBeenCalledWith("w1", "start");
    expect(err).toHaveBeenCalled();
    err.mockRestore(); warn.mockRestore();
  });

  it("startWorkspace with an explicit null skips the lookup and starts plainly", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const c = coder({ getWorkspace: vi.fn() });
    await startWorkspace(c, "w1", null);
    expect(c.getWorkspace).not.toHaveBeenCalled();
    expect(c.setTransition).toHaveBeenCalledWith("w1", "start");
    warn.mockRestore();
  });

  it("maps outdated and the active version id into the view", async () => {
    const c = coder({ listMyWorkspaces: vi.fn(async () => [
      { id: "a", name: "a", owner_name: "u", template_name: "t", outdated: true, template_active_version_id: "v2", latest_build: { status: "stopped", transition: "stop" } },
      { id: "b", name: "b", owner_name: "u", template_name: "t", latest_build: { status: "stopped", transition: "stop" } },
    ]) });
    const [a, b] = await listWorkspaceViews(c, "http://coder");
    expect(a).toMatchObject({ outdated: true, templateActiveVersionId: "v2" });
    expect(b).toMatchObject({ outdated: false, templateActiveVersionId: null });
  });

  it("showsUpdateOnStartHint: only stopped + outdated", () => {
    expect(showsUpdateOnStartHint({ status: "stopped", outdated: true })).toBe(true);
    expect(showsUpdateOnStartHint({ status: "stopped", outdated: false })).toBe(false);
    expect(showsUpdateOnStartHint({ status: "stopped" })).toBe(false);
    expect(showsUpdateOnStartHint({ status: "running", outdated: true })).toBe(false);
    expect(showsUpdateOnStartHint({ status: "failed", outdated: true })).toBe(false);
  });

  it("stopWorkspace calls setTransition('stop')", async () => {
    const c = coder();
    await stopWorkspace(c, "w1");
    expect(c.setTransition).toHaveBeenCalledWith("w1", "stop");
  });

  it("createFromTemplate returns a view", async () => {
    const view = await createFromTemplate(coder(), "http://coder", { templateId: "t1", name: "new" });
    expect(view).toMatchObject({ id: "w2", name: "new", status: "pending", url: "http://coder/@alice/new" });
  });

  it("createFromTemplate 는 환경을 environment 파라미터로 넘긴다", async () => {
    const c = coder();
    await createFromTemplate(c, "http://coder", { templateId: "t1", name: "new", environment: "cfd" });
    expect(c.createWorkspace).toHaveBeenCalledWith({ templateId: "t1", name: "new", parameters: [{ name: "environment", value: "cfd" }] });
  });

  it("createFromTemplate 는 환경이 없으면 파라미터를 싣지 않는다 — 템플릿 기본값(AI)이 된다", async () => {
    const c = coder();
    await createFromTemplate(c, "http://coder", { templateId: "t1", name: "new", environment: null });
    expect(c.createWorkspace).toHaveBeenCalledWith({ templateId: "t1", name: "new" });
  });
});

describe("hasPendingTransition", () => {
  it("전이 중 워크스페이스가 하나라도 있으면 true", () => {
    expect(hasPendingTransition([
      { id: "a", name: "a", status: "running", templateName: "t", url: "u", ownerName: "o", agent: null },
      { id: "b", name: "b", status: "starting", templateName: "t", url: "u", ownerName: "o", agent: null },
    ])).toBe(true);
  });

  it("모두 안정 상태면 false — 폴링을 멈춰야 한다", () => {
    expect(hasPendingTransition([
      { id: "a", name: "a", status: "running", templateName: "t", url: "u", ownerName: "o", agent: null },
      { id: "b", name: "b", status: "stopped", templateName: "t", url: "u", ownerName: "o", agent: null },
      { id: "c", name: "c", status: "failed", templateName: "t", url: "u", ownerName: "o", agent: null },
    ])).toBe(false);
  });

  it("빈 목록은 false", () => {
    expect(hasPendingTransition([])).toBe(false);
  });
});

describe("coderBaseForHost — 쿠키가 심긴 호스트로 Coder 를 열어야 한다", () => {
  const CODER = "http://100.100.1.10:30080";

  it("접속 호스트가 다르면 그 호스트로 Coder 를 연다 (포트/스킴은 유지)", () => {
    expect(coderBaseForHost(CODER, "lab-host:4001")).toBe("http://lab-host:30080");
  });

  it("포트 없는 Host(리버스프록시 80/443) 도 처리한다", () => {
    expect(coderBaseForHost(CODER, "portal.lab.example")).toBe("http://portal.lab.example:30080");
  });

  it("같은 호스트면 그대로", () => {
    expect(coderBaseForHost(CODER, "100.100.1.10:4001")).toBe(CODER);
  });

  it("Host 가 없거나 이상하면 설정값을 그대로 쓴다", () => {
    expect(coderBaseForHost(CODER, null)).toBe(CODER);
    expect(coderBaseForHost(CODER, "")).toBe(CODER);
  });

  it("IPv6 Host 도 깨지지 않는다", () => {
    expect(coderBaseForHost(CODER, "[::1]:4001")).toBe("http://[::1]:30080");
  });
});

describe("statusBadgeVariant — DESIGN.md: 색은 장식이 아니라 예외 상태에만", () => {
  it("running 은 잉크 채움(badge-solid) — 정상은 색이 아니라 무게로", () => {
    expect(statusBadgeVariant("running")).toBe("default");
  });

  it("실패 계열만 색을 쓴다(danger)", () => {
    expect(statusBadgeVariant("failed")).toBe("destructive");
    expect(statusBadgeVariant("canceled")).toBe("destructive");
  });

  it("나머지는 전부 outline — 화면에 saturated 상태색이 둘 이상 뜨면 off-system", () => {
    for (const s of ["stopped", "pending", "starting", "stopping", "canceling", "deleting", "deleted", "unknown"] as const) {
      expect(statusBadgeVariant(s)).toBe("outline");
    }
  });
})

import { workspaceLimitFor, countsTowardLimit, isDeletable, RESEARCHER_WORKSPACE_LIMIT } from "@/lib/workspaces";

describe("워크스페이스 개수 제한·삭제 판정", () => {
  it("관리자는 제한이 없고 연구원은 2개다", () => {
    expect(workspaceLimitFor(true)).toBeNull();
    expect(workspaceLimitFor(false)).toBe(2);
    expect(RESEARCHER_WORKSPACE_LIMIT).toBe(2);
  });
  it("정지·실패·삭제 중인 것도 세고, 삭제가 끝난 것만 세지 않는다", () => {
    for (const s of ["running", "stopped", "failed", "starting", "pending", "deleting"] as const) expect(countsTowardLimit({ status: s })).toBe(true);
    expect(countsTowardLimit({ status: "deleted" })).toBe(false);
  });
  it("정지·실패 상태만 지울 수 있다", () => {
    expect(isDeletable({ status: "stopped" })).toBe(true);
    expect(isDeletable({ status: "failed" })).toBe(true);
    for (const s of ["running", "starting", "stopping", "deleting"] as const) expect(isDeletable({ status: s })).toBe(false);
  });
});

import { listTemplateOptionsSafe } from "@/lib/workspaces";

// 리뷰 #15: 템플릿 조회 실패가 워크스페이스 목록을 가리면 돌고 있는 워크스페이스를 정지·삭제할 수 없다.
describe("listTemplateOptionsSafe — 템플릿 실패는 값으로 격리한다", () => {
  const okCoder = {
    getMe: vi.fn(async () => ({ organization_ids: ["org1"] })),
    listTemplates: vi.fn(async (_org: string) => [{ id: "t1", name: "cpu", display_name: "CPU", active_version_id: "v1" }]),
    listTemplateVersionResources: vi.fn(async (_v: string) => [] as any),
  };
  it("성공하면 템플릿과 error:false", async () => {
    const r = await listTemplateOptionsSafe(okCoder as any);
    expect(r.error).toBe(false);
    expect(r.templates.map((t) => t.id)).toEqual(["t1"]);
  });
  it("listTemplates 가 던지면 던지지 않고 error:true", async () => {
    const coder = { ...okCoder, listTemplates: vi.fn(async (_org: string): Promise<any> => { throw new Error("502"); }) };
    expect(await listTemplateOptionsSafe(coder as any)).toEqual({ templates: [], error: true });
  });
  it("getMe 실패·조직 없음도 error:true", async () => {
    expect((await listTemplateOptionsSafe({ ...okCoder, getMe: vi.fn(async (): Promise<any> => { throw new Error("x"); }) } as any)).error).toBe(true);
    expect((await listTemplateOptionsSafe({ ...okCoder, getMe: vi.fn(async () => ({ organization_ids: [] })) } as any)).error).toBe(true);
  });
});
