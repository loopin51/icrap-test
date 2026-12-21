import https from "node:https";

// 왜 fetch 가 아니라 node:https 인가: k3s 는 자체 CA 로 서명한 인증서를 쓴다. 전역 fetch 에
// 커스텀 CA 를 물리려면 undici Agent 가 필요한데 이 프로젝트에서는 undici 가 해석되지 않는다
// (2026-09-03 실측 MODULE_NOT_FOUND). 의존성을 늘리지 않고 내장 모듈로 해결한다.
// TLS 검증은 절대 끄지 않는다 — 토큰을 실어 보내는 연결이다.
export class K8sError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.name = "K8sError"; this.status = status; }
}

export interface K8sConfig { apiUrl: string; token: string; caCert: string }

const TIMEOUT_MS = 5_000;

type Method = "GET" | "POST" | "PATCH" | "DELETE";

export function makeK8sClient(cfg: K8sConfig) {
  const apiOrigin = new URL(cfg.apiUrl).origin;

  // 네 메서드가 이 함수 하나를 공유한다. 방어(origin·TLS·타임아웃)를 메서드마다 따로 두면
  // 새 메서드를 추가할 때 한 곳이 조용히 빠진다 — 쓰기 메서드에서 빠지면 그대로 토큰 유출이다.
  function send(method: Method, path: string, body: unknown, parse: "json" | "text", contentType = "application/json"): Promise<unknown> {
    const url = new URL(path, cfg.apiUrl);
    // path 가 절대 URL(또는 //host)이면 new URL(path, base) 는 base 를 무시한다. 호출자가
    // 사용자 입력을 경로에 이어 붙이는 순간 Bearer 토큰이 엉뚱한 호스트로 샌다.
    if (url.origin !== apiOrigin) {
      return Promise.reject(new K8sError(0, `k8s API 호스트를 벗어난 요청입니다: ${url.origin}`));
    }
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const headers: Record<string, string> = {
      Authorization: `Bearer ${cfg.token}`,
      // ⚠️ 텍스트 응답(pods/log)에 `text/plain` 을 보내면 안 된다. apiserver 가 **406** 을 준다:
      //    "only the following media types are accepted: application/json, application/yaml,
      //    application/vnd.kubernetes.protobuf"(2026-09-18 라이브 실측 — 로그 조회가 전부 502 였다).
      //    로그 엔드포인트는 Accept 와 무관하게 평문을 돌려주므로 `*/*` 로 열어 둔다.
      Accept: parse === "json" ? "application/json" : "*/*",
    };
    if (payload !== undefined) {
      headers["Content-Type"] = contentType;
      headers["Content-Length"] = String(Buffer.byteLength(payload));
    }

    return new Promise((resolve, reject) => {
      const req = https.request(
        {
          hostname: url.hostname,
          port: url.port,
          path: url.pathname + url.search,
          method,
          ca: cfg.caCert,
          rejectUnauthorized: true,
          headers,
        },
        (res) => {
          let text = "";
          res.setEncoding("utf8");
          res.on("data", (c: string) => { text += c; });
          res.on("end", () => {
            const status = res.statusCode ?? 0;
            if (status < 200 || status >= 300) {
              let msg = `k8s ${status}`;
              try { msg = (JSON.parse(text) as { message?: string }).message ?? msg; } catch { /* 본문이 JSON 이 아닐 수 있다 */ }
              reject(new K8sError(status, msg));
              return;
            }
            if (parse === "text") { resolve(text); return; }
            try { resolve(JSON.parse(text)); }
            catch { reject(new K8sError(status, "k8s 응답이 JSON 이 아닙니다")); }
          });
        },
      );
      req.setTimeout(TIMEOUT_MS, () => { req.destroy(new K8sError(504, "k8s 응답 시간 초과")); });
      req.on("error", (e: Error) => reject(e instanceof K8sError ? e : new K8sError(0, e.message)));
      if (payload !== undefined) req.write(payload);
      req.end();
    });
  }

  return {
    getJson<T>(path: string): Promise<T> { return send("GET", path, undefined, "json") as Promise<T>; },
    postJson<T>(path: string, body: unknown): Promise<T> { return send("POST", path, body, "json") as Promise<T>; },
    // JSON merge patch(RFC 7386). 값이 null 인 키는 지워진다 — ConfigMap 의 키 하나를 빼는 데 쓴다.
    patchJson<T>(path: string, body: unknown): Promise<T> {
      return send("PATCH", path, body, "json", "application/merge-patch+json") as Promise<T>;
    },
    // Server-side apply. 객체가 없으면 만들고, 있으면 같은 fieldManager 가 전에 쓴 필드 중 이번에 빠진 것을 지운다 —
    // merge patch 로는 빠진 필드가 남는다(예: readiness 의 httpGet 을 exec 로 바꾸면 둘 다 남아 무효). 본문은 JSON 이지만
    // JSON 은 YAML 이라 apply-patch+yaml 로 보낸다. force=true: 다른 관리자(kubectl 등)가 잡은 필드도 가져온다 —
    // 이 객체들의 원천은 포털이다.
    applyJson<T>(path: string, body: unknown, fieldManager: string): Promise<T> {
      const sep = path.includes("?") ? "&" : "?";
      const q = `fieldManager=${encodeURIComponent(fieldManager)}&force=true`;
      return send("PATCH", `${path}${sep}${q}`, body, "json", "application/apply-patch+yaml") as Promise<T>;
    },
    deleteJson<T>(path: string): Promise<T> { return send("DELETE", path, undefined, "json") as Promise<T>; },
    // 본문이 비었거나 JSON 이 아닌 DELETE 응답.
    deleteText(path: string): Promise<string> { return send("DELETE", path, undefined, "text") as Promise<string>; },
    getText(path: string): Promise<string> { return send("GET", path, undefined, "text") as Promise<string>; },
  };
}

// env 3개는 선택적이다. 없으면 null 을 주고 /cluster 만 안내를 띄운다 — serverEnv() 의
// REQUIRED 에 넣으면 env 가 빠진 순간 포털 전체가 부팅에 실패한다.
export function clusterConfig(): K8sConfig | null {
  const apiUrl = process.env.K8S_API_URL;
  const token = process.env.K8S_TOKEN;
  const ca = process.env.K8S_CA_CERT;
  if (!apiUrl || !token || !ca) return null;
  return { apiUrl, token, caCert: Buffer.from(ca, "base64").toString("utf8") };
}

// 잡 제출 전용(portal-jobs SA). 역시 선택적이다. 잡 토큰이 없을 때 읽기 토큰으로 대신하지
// 않는다 — 대신하면 권한 오류(403)가 "설정 누락" 이 아니라 "토큰 만료" 로 보여 원인을 가린다.
export function jobsClusterConfig(): K8sConfig | null {
  const apiUrl = process.env.K8S_API_URL;
  const token = process.env.K8S_JOBS_TOKEN;
  const ca = process.env.K8S_CA_CERT;
  if (!apiUrl || !token || !ca) return null;
  return { apiUrl, token, caCert: Buffer.from(ca, "base64").toString("utf8") };
}
