/**
 * Coder API 로 나가는 저수준 HTTP 왕복 하나. `CoderClient`(per-user 자격)와
 * `CoderAdminClient`(관리자 자격) 둘 다 이것을 쓴다.
 *
 * 자격의 경계는 인터페이스와 토큰 공급자에 있지 전송 코드에 있지 않다 — 그래서 이 파일을
 * 공유해도 "파일 경계가 곧 자격의 경계" 원칙과 충돌하지 않는다. 오히려 공유해야 하는
 * 이유가 있다: 401 재시도(딱 한 번, `onUnauthorized` 있을 때만)는 이 리포가 토큰 만료로
 * 이미 두 번 당한 대응책이라(Coder 관리자 토큰 7일, per-user 봉인 토큰 일괄 만료), 두 클라이언트에
 * 복사돼 있으면 한쪽만 고쳤을 때 조용히 갈라진다.
 */
export class CoderError extends Error {
  status: number;
  // Coder 응답의 detail. 원인이 message 가 아니라 여기에만 있는 경우가 있다(동시 생성의 duplicate key 500).
  detail?: string;
  constructor(status: number, message: string, detail?: string) {
    super(message);
    this.name = "CoderError";
    this.status = status;
    this.detail = detail;
  }
}

export interface CoderRequesterOptions {
  baseUrl: string;
  getToken: () => Promise<string>;
  onUnauthorized?: () => void;
}

export type CoderRequester = <T>(pathAndQuery: string, init?: RequestInit) => Promise<T>;

export function makeCoderRequester(opts: CoderRequesterOptions): CoderRequester {
  async function send(pathAndQuery: string, init: RequestInit | undefined, token: string) {
    return fetch(`${opts.baseUrl}${pathAndQuery}`, {
      ...init,
      headers: { "Coder-Session-Token": token, "content-type": "application/json", ...(init?.headers ?? {}) },
      cache: "no-store",
    });
  }

  return async function req<T>(pathAndQuery: string, init?: RequestInit): Promise<T> {
    let res = await send(pathAndQuery, init, await opts.getToken());
    // 관리자·per-user 토큰 모두 만료가 일상이다 — 한 번만 재시도한다.
    if (res.status === 401 && opts.onUnauthorized) {
      opts.onUnauthorized();
      res = await send(pathAndQuery, init, await opts.getToken());
    }
    if (!res.ok) {
      let msg = res.statusText;
      let detail: string | undefined;
      try {
        const body = (await res.json()) as { message?: string; detail?: string };
        msg = body.message ?? msg;
        detail = typeof body.detail === "string" ? body.detail : undefined;
      } catch {
        /* ignore */
      }
      throw new CoderError(res.status, msg, detail);
    }
    if (res.status === 204) return undefined as T;
    return (await res.json()) as T;
  };
}
