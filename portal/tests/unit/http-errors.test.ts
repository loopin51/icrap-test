import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { CoderError } from "@/lib/coder/client";
import { coderUserMessage, upstreamFailure } from "@/lib/http-errors";

let log: ReturnType<typeof vi.spyOn>;
beforeEach(() => { log = vi.spyOn(console, "error").mockImplementation(() => {}); });
afterEach(() => { log.mockRestore(); });

describe("coderUserMessage — Coder 가 400/409 로 거부한 사유만 통과시킨다", () => {
  it("400·409 의 message 는 통과", () => {
    expect(coderUserMessage(new CoderError(409, 'Workspace with name "a" already exists'))).toBe('Workspace with name "a" already exists');
    expect(coderUserMessage(new CoderError(400, "Invalid name"))).toBe("Invalid name");
  });
  it("401·403·404·5xx 와 CoderError 가 아닌 오류는 null", () => {
    for (const status of [401, 403, 404, 500, 502, 503]) expect(coderUserMessage(new CoderError(status, "x"))).toBeNull();
    expect(coderUserMessage(new Error("connect ECONNREFUSED 100.100.1.10:30080"))).toBeNull();
    expect(coderUserMessage(Object.assign(new Error("x"), { status: 409 }))).toBeNull();
  });
  it("빈 문자열·지나치게 긴 본문은 null, 제어 문자는 공백으로", () => {
    expect(coderUserMessage(new CoderError(400, "  "))).toBeNull();
    expect(coderUserMessage(new CoderError(400, "x".repeat(201)))).toBeNull();
    expect(coderUserMessage(new CoderError(400, "a\nb\u0000c"))).toBe("a b c");
  });
});

describe("upstreamFailure", () => {
  it("원문은 로그에만, 응답에는 코드와 고정 문구만", async () => {
    const res = upstreamFailure("api/x", Object.assign(new Error("dial tcp 10.0.0.1:5432: refused"), { status: 500 }), { error: "boom", status: 502, detail: "고정 문구" });
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "boom", detail: "고정 문구" });
    expect(log).toHaveBeenCalledWith("[api/x] boom (status=500):", "dial tcp 10.0.0.1:5432: refused");
  });
  it("detail 을 생략하면 필드를 싣지 않는다 / extra 와 headers 를 싣는다", async () => {
    const res = upstreamFailure("api/x", new Error("secret"), { error: "boom", status: 500, extra: { limit: 2 }, headers: { "Cache-Control": "no-store" } });
    expect(await res.json()).toEqual({ error: "boom", limit: 2 });
    expect(res.headers.get("cache-control")).toBe("no-store");
  });
  it("passCoderMessage: Coder 400/409 만 detail 을 대체하고 5xx 는 고정 문구", async () => {
    const spec = { error: "create_failed", status: 502, passCoderMessage: true, detail: "고정" };
    expect((await upstreamFailure("t", new CoderError(409, "이미 있음"), spec).json()).detail).toBe("이미 있음");
    expect((await upstreamFailure("t", new CoderError(500, "10.0.0.1 down"), spec).json()).detail).toBe("고정");
  });
});
