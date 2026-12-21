import { describe, it, expect, vi, afterEach } from "vitest";
import { makeCoderClient } from "@/lib/coder/client";
import { makeAdminTokenProvider } from "@/lib/coder/admin-session";

afterEach(() => vi.unstubAllGlobals());

function res(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

describe("makeCoderClient with a token provider", () => {
  it("401이면 토큰을 새로 받아 한 번 재시도한다", async () => {
    const tokens = ["stale", "fresh"];
    let issued = 0;
    const f = vi
      .fn()
      .mockResolvedValueOnce(res(401, { message: "API key is invalid." }))
      .mockResolvedValueOnce(res(200, { id: "u1", username: "admin", organization_ids: ["org1"] }));
    vi.stubGlobal("fetch", f);

    const client = makeCoderClient({
      baseUrl: "http://coder",
      getToken: async () => tokens[Math.min(issued, tokens.length - 1)],
      onUnauthorized: () => { issued++; },
    });

    const me = await client.getMe();

    expect(me.username).toBe("admin");
    expect(f).toHaveBeenCalledTimes(2);
    expect((f.mock.calls[0][1] as RequestInit).headers).toMatchObject({ "Coder-Session-Token": "stale" });
    expect((f.mock.calls[1][1] as RequestInit).headers).toMatchObject({ "Coder-Session-Token": "fresh" });
  });

  it("재시도도 401이면 그대로 실패시킨다(무한루프 금지)", async () => {
    const f = vi.fn(async () => res(401, { message: "API key is invalid." }));
    vi.stubGlobal("fetch", f);

    const client = makeCoderClient({
      baseUrl: "http://coder",
      getToken: async () => "always-stale",
      onUnauthorized: () => {},
    });

    await expect(client.getMe()).rejects.toMatchObject({ status: 401 });
    expect(f).toHaveBeenCalledTimes(2);
  });

  it("401이 아닌 오류는 재시도하지 않는다", async () => {
    const f = vi.fn(async () => res(500, { message: "boom" }));
    vi.stubGlobal("fetch", f);

    const client = makeCoderClient({
      baseUrl: "http://coder",
      getToken: async () => "tok",
      onUnauthorized: () => {},
    });

    await expect(client.getMe()).rejects.toMatchObject({ status: 500 });
    expect(f).toHaveBeenCalledTimes(1);
  });
});

describe("makeAdminTokenProvider", () => {
  it("최초 호출에서 email/password로 로그인해 세션 토큰을 얻는다", async () => {
    const f = vi.fn(async (_url: string, _init?: RequestInit) => res(201, { session_token: "sess-1" }));
    vi.stubGlobal("fetch", f);

    const p = makeAdminTokenProvider({ baseUrl: "http://coder", email: "a@x.io", password: "pw" });

    expect(await p.getToken()).toBe("sess-1");
    const [url, init] = f.mock.calls[0];
    expect(url).toBe("http://coder/api/v2/users/login");
    expect(JSON.parse(init?.body as string)).toEqual({ email: "a@x.io", password: "pw" });
  });

  it("두 번째 호출은 캐시를 써서 다시 로그인하지 않는다", async () => {
    const f = vi.fn(async () => res(201, { session_token: "sess-1" }));
    vi.stubGlobal("fetch", f);

    const p = makeAdminTokenProvider({ baseUrl: "http://coder", email: "a@x.io", password: "pw" });
    await p.getToken();
    await p.getToken();

    expect(f).toHaveBeenCalledTimes(1);
  });

  it("invalidate 후에는 다시 로그인해 새 토큰을 준다", async () => {
    const f = vi
      .fn()
      .mockResolvedValueOnce(res(201, { session_token: "sess-1" }))
      .mockResolvedValueOnce(res(201, { session_token: "sess-2" }));
    vi.stubGlobal("fetch", f);

    const p = makeAdminTokenProvider({ baseUrl: "http://coder", email: "a@x.io", password: "pw" });
    expect(await p.getToken()).toBe("sess-1");
    p.invalidate();
    expect(await p.getToken()).toBe("sess-2");
    expect(f).toHaveBeenCalledTimes(2);
  });

  it("동시에 여러 번 불러도 로그인은 한 번만 한다", async () => {
    let resolve!: (v: Response) => void;
    const f = vi.fn(() => new Promise<Response>((r) => { resolve = r; }));
    vi.stubGlobal("fetch", f);

    const p = makeAdminTokenProvider({ baseUrl: "http://coder", email: "a@x.io", password: "pw" });
    const both = Promise.all([p.getToken(), p.getToken()]);
    resolve(res(201, { session_token: "sess-1" }));

    expect(await both).toEqual(["sess-1", "sess-1"]);
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("로그인 실패는 CoderError로 올린다", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => res(401, { message: "Incorrect email or password." })));

    const p = makeAdminTokenProvider({ baseUrl: "http://coder", email: "a@x.io", password: "bad" });

    await expect(p.getToken()).rejects.toMatchObject({ status: 401 });
  });
});
