import { describe, it, expect, vi, beforeEach } from "vitest";

const request = vi.fn();
vi.mock("node:https", () => ({ default: { request: (...a: unknown[]) => request(...a) }, request: (...a: unknown[]) => request(...a) }));

import { makeK8sClient, clusterConfig, jobsClusterConfig } from "@/lib/k8s/client";

const CFG = { apiUrl: "https://k8s.test:6443", token: "tok", caCert: "-----BEGIN CERTIFICATE-----\nx\n-----END CERTIFICATE-----" };

// https.request 흉내: 지정한 status/body 로 응답하는 가짜 req/res 를 만든다.
function respondWith(status: number, body: unknown) {
  request.mockImplementation((_opts: unknown, cb: (res: unknown) => void) => {
    const handlers: Record<string, (arg?: unknown) => void> = {};
    const res = {
      statusCode: status,
      setEncoding() {},
      on(ev: string, h: (arg?: unknown) => void) { handlers[ev] = h; return res; },
    };
    setTimeout(() => {
      cb(res);
      handlers.data?.(JSON.stringify(body));
      handlers.end?.();
    }, 0);
    return { on() { return this; }, end() {}, destroy() {}, setTimeout() {} };
  });
}

// 쓰기 요청용: req.write 로 들어온 본문을 모아 둔다. 응답 본문은 문자열 그대로 흘린다.
function respondRaw(status: number, rawBody: string) {
  const written: string[] = [];
  request.mockImplementation((_opts: unknown, cb: (res: unknown) => void) => {
    const handlers: Record<string, (arg?: unknown) => void> = {};
    const res = { statusCode: status, setEncoding() {}, on(ev: string, h: (arg?: unknown) => void) { handlers[ev] = h; return res; } };
    setTimeout(() => { cb(res); handlers.data?.(rawBody); handlers.end?.(); }, 0);
    return { on() { return this; }, write(chunk: string) { written.push(chunk); }, end() {}, destroy() {}, setTimeout() {} };
  });
  return written;
}

beforeEach(() => { request.mockReset(); });

describe("makeK8sClient", () => {
  it("200 이면 JSON 을 준다", async () => {
    respondWith(200, { items: [{ name: "n1" }] });
    const out = await makeK8sClient(CFG).getJson<{ items: unknown[] }>("/api/v1/nodes");
    expect(out.items).toHaveLength(1);
  });

  it("Bearer 토큰과 CA 를 실어 보낸다", async () => {
    respondWith(200, {});
    await makeK8sClient(CFG).getJson("/api/v1/nodes");
    const opts = request.mock.calls[0][0] as { headers: Record<string, string>; ca: string; rejectUnauthorized: boolean };
    expect(opts.headers.Authorization).toBe("Bearer tok");
    expect(opts.ca).toContain("BEGIN CERTIFICATE");
    // TLS 검증을 끄면 토큰을 아무에게나 넘겨줄 수 있다 — 반드시 켜져 있어야 한다.
    expect(opts.rejectUnauthorized).not.toBe(false);
  });

  it("401 은 status 를 실은 K8sError — 만료를 UI 가 구분해야 한다", async () => {
    respondWith(401, { message: "Unauthorized" });
    await expect(makeK8sClient(CFG).getJson("/api/v1/nodes")).rejects.toMatchObject({ name: "K8sError", status: 401 });
  });

  it("404 도 K8sError — CRD 미설치를 부분 실패로 다룬다", async () => {
    respondWith(404, { message: "not found" });
    await expect(makeK8sClient(CFG).getJson("/apis/kueue.x-k8s.io/v1beta1/clusterqueues")).rejects.toMatchObject({ status: 404 });
  });

  it("path 가 다른 호스트로 풀리는 절대 URL 이면 요청 자체를 보내지 않고 거부한다 — 토큰 유출 방지", async () => {
    // new URL(path, base) 는 path 가 절대 URL 이면 base 를 무시한다. getJson 은 공용 리더로
    // export 되어 있어, 나중에 사용자 입력을 이어붙이는 호출자가 생기면 이게 토큰 유출 경로가
    // 된다 — origin 이 설정된 apiUrl 과 다르면 network I/O 없이 즉시 거부해야 한다.
    await expect(makeK8sClient(CFG).getJson("https://evil.example/api/v1/nodes")).rejects.toMatchObject({ name: "K8sError" });
    expect(request).not.toHaveBeenCalled();
  });

  it("postJson 은 POST 로 JSON 본문과 Content-Type 을 보낸다", async () => {
    const written = respondRaw(201, JSON.stringify({ metadata: { name: "j1" } }));
    const out = await makeK8sClient(CFG).postJson<{ metadata: { name: string } }>("/apis/batch/v1/namespaces/team-a/jobs", { kind: "Job" });
    expect(out.metadata.name).toBe("j1");
    const opts = request.mock.calls[0][0] as { method: string; headers: Record<string, string> };
    expect(opts.method).toBe("POST");
    expect(opts.headers["Content-Type"]).toBe("application/json");
    expect(opts.headers["Content-Length"]).toBe(String(Buffer.byteLength('{"kind":"Job"}')));
    expect(written.join("")).toBe('{"kind":"Job"}');
  });

  it("patchJson 은 PATCH 로 merge-patch Content-Type 과 본문을 보낸다 — null 은 키 삭제로 전달된다", async () => {
    const written = respondRaw(200, "{}");
    await makeK8sClient(CFG).patchJson("/api/v1/namespaces/workloads/configmaps/lab-team-membership", { data: { a: null } });
    const opts = request.mock.calls[0][0] as { method: string; headers: Record<string, string> };
    expect(opts.method).toBe("PATCH");
    expect(opts.headers["Content-Type"]).toBe("application/merge-patch+json");
    expect(written.join("")).toBe('{"data":{"a":null}}');
  });

  it("applyJson 은 server-side apply 다 — apply-patch+yaml, fieldManager·force 쿼리, 기존 쿼리와 이어 붙인다", async () => {
    const written = respondRaw(200, "{}");
    await makeK8sClient(CFG).applyJson("/apis/apps/v1/namespaces/team-a/deployments/demo", { kind: "Deployment" }, "icrap-portal");
    let opts = request.mock.calls[0][0] as { method: string; path: string; headers: Record<string, string> };
    expect(opts.method).toBe("PATCH");
    expect(opts.headers["Content-Type"]).toBe("application/apply-patch+yaml");
    expect(opts.path).toBe("/apis/apps/v1/namespaces/team-a/deployments/demo?fieldManager=icrap-portal&force=true");
    expect(written.join("")).toBe('{"kind":"Deployment"}');

    respondRaw(200, "{}");
    await makeK8sClient(CFG).applyJson("/api/v1/namespaces/team-a/services/s?dryRun=All", {}, "icrap portal");
    opts = request.mock.calls[1][0] as { method: string; path: string; headers: Record<string, string> };
    expect(opts.path).toBe("/api/v1/namespaces/team-a/services/s?dryRun=All&fieldManager=icrap%20portal&force=true");
  });

  it("deleteJson 은 DELETE 를 보내고 본문을 쓰지 않는다", async () => {
    const written = respondRaw(200, "{}");
    await makeK8sClient(CFG).deleteJson("/apis/batch/v1/namespaces/team-a/jobs/j1?propagationPolicy=Background");
    const opts = request.mock.calls[0][0] as { method: string; path: string };
    expect(opts.method).toBe("DELETE");
    expect(opts.path).toBe("/apis/batch/v1/namespaces/team-a/jobs/j1?propagationPolicy=Background");
    expect(written).toEqual([]);
  });

  it("getText 는 JSON 이 아닌 본문(로그)을 그대로 준다", async () => {
    respondRaw(200, "line1\nline2\n");
    expect(await makeK8sClient(CFG).getText("/api/v1/namespaces/team-a/pods/p/log")).toBe("line1\nline2\n");
  });

  it("getText 는 Accept 를 text/plain 으로 보내지 않는다 — apiserver 가 406 을 준다", async () => {
    // 2026-09-18 라이브 실측: `Accept: text/plain` 이면 pods/log 가
    // "only the following media types are accepted: application/json, ..." 406 으로 거부되고
    // 포털의 로그 조회가 전부 502 가 됐다. 로그는 Accept 와 무관하게 평문으로 온다.
    respondRaw(200, "line1\n");
    await makeK8sClient(CFG).getText("/api/v1/namespaces/team-a/pods/p/log");
    const opts = request.mock.calls[0][0] as { headers: Record<string, string> };
    expect(opts.headers.Accept).not.toBe("text/plain");
    expect(opts.headers.Accept).toBe("*/*");
  });

  it("쓰기 메서드도 status 를 실은 K8sError 를 던진다", async () => {
    respondRaw(409, JSON.stringify({ message: "already exists" }));
    await expect(makeK8sClient(CFG).postJson("/apis/batch/v1/namespaces/team-a/jobs", {})).rejects.toMatchObject({ name: "K8sError", status: 409, message: "already exists" });
  });

  it("쓰기 메서드도 다른 호스트로 풀리는 경로는 보내지 않는다", async () => {
    await expect(makeK8sClient(CFG).postJson("https://evil.example/x", {})).rejects.toMatchObject({ name: "K8sError" });
    await expect(makeK8sClient(CFG).deleteJson("//evil.example/x")).rejects.toMatchObject({ name: "K8sError" });
    await expect(makeK8sClient(CFG).getText("https://evil.example/x")).rejects.toMatchObject({ name: "K8sError" });
    expect(request).not.toHaveBeenCalled();
  });
});

describe("clusterConfig", () => {
  // 테스트 격리: 매 테스트 앞에서 세 env 를 전부 지우고, 각 테스트가 자신에게 필요한 것만
  // 설정한다. (브리핑 원안은 순서 의존적 — 두 번째 테스트가 K8S_TOKEN 만 지우고 나머지 두
  // env 는 첫 테스트가 남긴 값에 기대고 있어, 단독/역순 실행 시 공허하게 통과할 위험이 있었다.)
  beforeEach(() => {
    delete process.env.K8S_API_URL;
    delete process.env.K8S_TOKEN;
    delete process.env.K8S_CA_CERT;
  });

  it("env 가 다 있으면 설정을 준다 (CA 는 base64 로 들어온다)", () => {
    process.env.K8S_API_URL = "https://k8s.test:6443";
    process.env.K8S_TOKEN = "tok";
    process.env.K8S_CA_CERT = Buffer.from("CERTDATA").toString("base64");
    expect(clusterConfig()).toEqual({ apiUrl: "https://k8s.test:6443", token: "tok", caCert: "CERTDATA" });
  });

  it("하나라도 없으면 null — 포털 전체가 죽으면 안 된다", () => {
    process.env.K8S_API_URL = "https://k8s.test:6443";
    process.env.K8S_CA_CERT = Buffer.from("CERTDATA").toString("base64");
    // K8S_TOKEN 은 의도적으로 설정하지 않는다.
    expect(clusterConfig()).toBeNull();
  });
});

describe("jobsClusterConfig", () => {
  beforeEach(() => {
    delete process.env.K8S_API_URL;
    delete process.env.K8S_TOKEN;
    delete process.env.K8S_JOBS_TOKEN;
    delete process.env.K8S_CA_CERT;
  });

  it("잡 토큰을 읽고 URL·CA 는 읽기 토큰과 공유한다", () => {
    process.env.K8S_API_URL = "https://k8s.test:6443";
    process.env.K8S_JOBS_TOKEN = "jobs-tok";
    process.env.K8S_TOKEN = "reader-tok";
    process.env.K8S_CA_CERT = Buffer.from("CERTDATA").toString("base64");
    expect(jobsClusterConfig()).toEqual({ apiUrl: "https://k8s.test:6443", token: "jobs-tok", caCert: "CERTDATA" });
  });

  it("잡 토큰이 없으면 null — 읽기 토큰으로 대신하지 않는다", () => {
    process.env.K8S_API_URL = "https://k8s.test:6443";
    process.env.K8S_TOKEN = "reader-tok";
    process.env.K8S_CA_CERT = Buffer.from("CERTDATA").toString("base64");
    expect(jobsClusterConfig()).toBeNull();
  });
});
