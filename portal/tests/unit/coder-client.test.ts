import { describe, it, expect, vi, afterEach } from "vitest";
import { makeCoderClient } from "@/lib/coder/client";

function mockFetch(status: number, body: unknown) {
  // 파라미터를 명시해야 mock.calls[0]가 [string, RequestInit | undefined] 로 타입돼
  // calls[0][0] 접근에서 TS2493(빈 튜플 인덱싱)이 나지 않는다.
  return vi.fn(async (_url: string, _init?: RequestInit) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
}
afterEach(() => vi.unstubAllGlobals());

const client = () => makeCoderClient({ baseUrl: "http://coder", token: "tok" });

describe("makeCoderClient", () => {
  it("getMe hits /api/v2/users/me with session-token header", async () => {
    const f = mockFetch(200, { id: "u1", username: "alice", organization_ids: ["org1"] });
    vi.stubGlobal("fetch", f);
    const me = await client().getMe();
    expect(me.username).toBe("alice");
    const [url, init] = f.mock.calls[0];
    expect(url).toBe("http://coder/api/v2/users/me");
    expect(init?.headers).toMatchObject({ "Coder-Session-Token": "tok" });
  });

  it("listMyWorkspaces unwraps {workspaces:[...]}", async () => {
    const f = mockFetch(200, { workspaces: [{ id: "w1", name: "box", owner_name: "alice", template_name: "cpu-devbox", latest_build: { status: "running", transition: "start" } }] });
    vi.stubGlobal("fetch", f);
    const ws = await client().listMyWorkspaces();
    expect(ws).toHaveLength(1);
    expect(ws[0].latest_build.status).toBe("running");
    expect(f.mock.calls[0][0]).toBe("http://coder/api/v2/workspaces?q=owner%3Ame");
  });

  it("createWorkspace POSTs to /users/me/workspaces with template_id", async () => {
    const f = mockFetch(201, { id: "w2", name: "new", owner_name: "alice", template_name: "cpu-devbox", latest_build: { status: "pending", transition: "start" } });
    vi.stubGlobal("fetch", f);
    const ws = await client().createWorkspace({ templateId: "t1", name: "new" });
    expect(ws.id).toBe("w2");
    const [url, init] = f.mock.calls[0];
    expect(url).toBe("http://coder/api/v2/users/me/workspaces");
    expect(JSON.parse(init?.body as string)).toMatchObject({ template_id: "t1", name: "new" });
  });

  it("createWorkspace 는 parameters 가 있으면 rich_parameter_values 로 싣는다", async () => {
    const f = mockFetch(201, { id: "w2", name: "new", owner_name: "alice", template_name: "cpu-devbox", latest_build: { status: "pending", transition: "start" } });
    vi.stubGlobal("fetch", f);
    await client().createWorkspace({ templateId: "t1", name: "new", parameters: [{ name: "environment", value: "cfd" }] });
    expect(JSON.parse(f.mock.calls[0][1]?.body as string)).toEqual({ template_id: "t1", name: "new", rich_parameter_values: [{ name: "environment", value: "cfd" }] });
  });

  it("createWorkspace 는 parameters 가 없으면 rich_parameter_values 를 아예 싣지 않는다(템플릿 기본값)", async () => {
    const f = mockFetch(201, { id: "w2", name: "new", owner_name: "alice", template_name: "cpu-devbox", latest_build: { status: "pending", transition: "start" } });
    vi.stubGlobal("fetch", f);
    await client().createWorkspace({ templateId: "t1", name: "new", parameters: [] });
    expect(JSON.parse(f.mock.calls[0][1]?.body as string)).toEqual({ template_id: "t1", name: "new" });
  });

  it("listTemplateVersionParameters 는 rich-parameters 를 읽는다", async () => {
    const f = mockFetch(200, [{ name: "environment", options: [] }]);
    vi.stubGlobal("fetch", f);
    const params = await client().listTemplateVersionParameters("v1");
    expect(params[0].name).toBe("environment");
    expect(f.mock.calls[0][0]).toBe("http://coder/api/v2/templateversions/v1/rich-parameters");
  });

  it("setTransition POSTs a build", async () => {
    const f = mockFetch(201, { id: "b1" });
    vi.stubGlobal("fetch", f);
    await client().setTransition("w1", "stop");
    const [url, init] = f.mock.calls[0];
    expect(url).toBe("http://coder/api/v2/workspaces/w1/builds");
    expect(JSON.parse(init?.body as string)).toMatchObject({ transition: "stop" });
  });

  it("setTransition start with templateVersionId pins template_version_id; stop never sends one", async () => {
    const f = mockFetch(201, { id: "b1" });
    vi.stubGlobal("fetch", f);
    await client().setTransition("w1", "start", { templateVersionId: "v-active" });
    expect(JSON.parse(f.mock.calls[0][1]?.body as string)).toEqual({ transition: "start", template_version_id: "v-active" });
    await client().setTransition("w1", "start");
    expect(JSON.parse(f.mock.calls[1][1]?.body as string)).toEqual({ transition: "start" });
    await client().setTransition("w1", "stop");
    expect(JSON.parse(f.mock.calls[2][1]?.body as string)).toEqual({ transition: "stop" });
  });

  it("throws CoderError with status on non-2xx", async () => {
    vi.stubGlobal("fetch", mockFetch(401, { message: "unauthorized" }));
    await expect(client().getMe()).rejects.toMatchObject({ name: "CoderError", status: 401 });
  });

  // Coder 는 원인을 message 가 아니라 detail 에 싣는다(사용자 동시 생성 경합의 500 이 duplicate key 를 detail 로만 알린다).
  it("CoderError carries the response detail", async () => {
    vi.stubGlobal("fetch", mockFetch(500, { message: "Internal error creating user.", detail: "pq: duplicate key value violates unique constraint \"idx_users_email\"" }));
    await expect(client().getMe()).rejects.toMatchObject({ status: 500, message: "Internal error creating user.", detail: expect.stringContaining("duplicate key") });
  });

  // 토큰 이름은 사용자마다 유일해야 한다(같으면 Coder 409). 같은 사용자의 토큰을 같은 밀리초에 두 번 만들 수 있다
  // (동시 첫 접속의 복구 경로가 각자 토큰을 만든다 — 2026-10-16 실제 Coder 로 재현).
  it("createUserToken names stay unique within the same millisecond", async () => {
    const f = mockFetch(201, { key: "k" });
    vi.stubGlobal("fetch", f);
    const now = vi.spyOn(Date, "now").mockReturnValue(1760000000000);
    try {
      await client().createUserToken("u9");
      await client().createUserToken("u9");
    } finally {
      now.mockRestore();
    }
    const names = f.mock.calls.map((c) => JSON.parse(c[1]?.body as string).token_name as string);
    expect(names[0]).not.toBe(names[1]);
    for (const n of names) expect(n).toMatch(/^portal-1760000000000-[0-9a-f]{8}$/);
  });

  it("createUserToken returns key", async () => {
    vi.stubGlobal("fetch", mockFetch(201, { key: "new-token" }));
    expect(await client().createUserToken("u9")).toBe("new-token");
  });

  it("getUser fetches /api/v2/users/{usernameOrId}", async () => {
    const f = mockFetch(200, { id: "cu1", username: "alice", organization_ids: ["org1"] });
    vi.stubGlobal("fetch", f);
    const u = await client().getUser("alice");
    expect(u.id).toBe("cu1");
    expect(f.mock.calls[0][0]).toBe("http://coder/api/v2/users/alice");
  });

  it("createUser POSTs organization_ids (Coder v2 requires it)", async () => {
    const f = mockFetch(201, { id: "cu1", username: "alice", organization_ids: ["org1"] });
    vi.stubGlobal("fetch", f);
    await client().createUser({ email: "a@x.io", username: "alice", password: "pw", organizationIds: ["org1"] });
    const [url, init] = f.mock.calls[0];
    expect(url).toBe("http://coder/api/v2/users");
    expect(JSON.parse(init?.body as string)).toMatchObject({ email: "a@x.io", username: "alice", organization_ids: ["org1"] });
  });

  it("listTemplateVersionResources returns resources with metadata", async () => {
    const f = mockFetch(200, [
      {
        id: "r1", type: "kubernetes_persistent_volume_claim", name: "home",
        workspace_transition: "start", hide: false, icon: "", daily_cost: 0,
        metadata: [
          { key: "lab.spec.cpu_limit", value: "2", sensitive: false },
          { key: "lab.spec.disk", value: "20Gi", sensitive: false },
        ],
      },
      {
        id: "r2", type: "kubernetes_persistent_volume_claim", name: "home",
        workspace_transition: "stop", hide: false, icon: "", daily_cost: 0,
        metadata: [{ key: "lab.spec.cpu_limit", value: "2", sensitive: false }],
      },
    ]);
    vi.stubGlobal("fetch", f);
    const rs = await client().listTemplateVersionResources("v1");
    const [url] = f.mock.calls[0];
    expect(url).toBe("http://coder/api/v2/templateversions/v1/resources");
    expect(rs).toHaveLength(2);
    expect(rs[0].metadata?.[0]).toEqual({ key: "lab.spec.cpu_limit", value: "2", sensitive: false });
  });
});
