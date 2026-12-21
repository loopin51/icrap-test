import { CoderError } from "./client";

/**
 * Coder 관리자 세션 토큰 공급자.
 *
 * 왜 필요한가: Coder 서버가 `max-admin-token-lifetime` 으로 관리자 역할 사용자의 API 토큰
 * 수명을 제한한다(이 배포는 168h=7일). 그래서 발급해 둔 장수명 토큰을 env 에 박아두는 방식은
 * 반드시 주기적으로 죽는다 — 실제로 2026-09-02 에 관리자 토큰·CLI 세션·포털의 per-user 봉인
 * 토큰이 한꺼번에 만료돼 신원 부트스트랩이 멈췄다.
 *
 * 대신 email/password 로 그때그때 로그인해 세션 토큰을 받고 캐시한다. 만료(401)는
 * `invalidate()` 로 버리면 다음 호출에서 자동으로 다시 로그인한다.
 */
export interface AdminTokenProvider {
  getToken(): Promise<string>;
  invalidate(): void;
}

export function makeAdminTokenProvider({
  baseUrl,
  email,
  password,
}: {
  baseUrl: string;
  email: string;
  password: string;
}): AdminTokenProvider {
  let cached: string | null = null;
  // 동시 요청이 각자 로그인해 세션을 남발하지 않도록 진행 중인 로그인을 공유한다.
  let inFlight: Promise<string> | null = null;

  async function login(): Promise<string> {
    const res = await fetch(`${baseUrl}/api/v2/users/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password }),
      cache: "no-store",
    });
    if (!res.ok) {
      let msg = res.statusText;
      try {
        msg = ((await res.json()) as { message?: string }).message ?? msg;
      } catch {
        /* ignore */
      }
      throw new CoderError(res.status, msg);
    }
    const body = (await res.json()) as { session_token?: string };
    if (!body.session_token) throw new CoderError(500, "login response has no session_token");
    return body.session_token;
  }

  return {
    async getToken() {
      if (cached) return cached;
      if (!inFlight) {
        inFlight = login()
          .then((t) => {
            cached = t;
            return t;
          })
          .finally(() => {
            inFlight = null;
          });
      }
      return inFlight;
    },
    invalidate() {
      cached = null;
    },
  };
}
