import { serverEnv } from "@/lib/env";
import { requireActiveUser } from "@/lib/admin/guard";
import { identityStore } from "@/lib/identity-store";
import { makeCoderClient } from "@/lib/coder/client";
import { makeAdminTokenProvider } from "@/lib/coder/admin-session";
import { getOrCreateCoderClient } from "@/lib/identity";
import type { CoderClient } from "@/lib/coder/client";
import { makeCoderAdminClient, type CoderAdminClient } from "@/lib/coder/admin-client";

// userId·email: 공개 도메인 "열기" 가 티켓에 신원을 담아야 해서 함께 돌려준다.
// isAdmin: 포털 역할(platform.profiles.role). 게이트를 거친 userCoder() 만 채운다 — 없으면 관리자가
// 아닌 것으로 본다(워크스페이스 개수 제한이 걸리는 쪽으로 닫힌다).
export interface UserCoderContext { coder: CoderClient; baseUrl: string; getToken: () => Promise<string>; userId: string; email: string; isAdmin?: boolean }

// 게이트를 통과한 신원으로 클라이언트만 만든다. 쿠키 경로(userCoder)와 토큰 경로(/api/v1)가
// 이 함수를 공유한다 — 신원 확인 방법만 다르고 그 뒤는 같아야 한다.
export async function userCoderFor(identity: { userId: string; email: string }): Promise<UserCoderContext> {
  const env = serverEnv();
  const baseUrl = env.CODER_URL;
  const adminTokens = adminTokenProvider(baseUrl, env.CODER_ADMIN_EMAIL, env.CODER_ADMIN_PASSWORD);
  let getUserToken: (() => Promise<string>) | null = null;
  const coder = await getOrCreateCoderClient({
    userId: identity.userId,
    email: identity.email,
    admin: identityStore(),
    adminCoder: makeCoderClient({
      baseUrl,
      getToken: () => adminTokens.getToken(),
      onUnauthorized: () => adminTokens.invalidate(),
    }),
    // 사용자 토큰도 만료되므로 공급자를 그대로 넘긴다 — 401 이면 identity 가 재발급·재봉인한다.
    makeUserCoder: (o) => {
      getUserToken = o.getToken;
      return makeCoderClient({ baseUrl, getToken: o.getToken, onUnauthorized: o.onUnauthorized });
    },
  });
  if (!getUserToken) throw new Error("makeUserCoder was never called");
  return { coder, baseUrl, getToken: getUserToken, userId: identity.userId, email: identity.email };
}

// getToken 도 함께 돌려준다 — "열기"(/api/workspaces/[id]/open)가 이 토큰을 Coder 세션
// 쿠키로 심어야 사용자가 Coder 에 다시 로그인하지 않는다.
export async function userCoder(): Promise<UserCoderContext | null> {
  // 만료·정지된 계정은 자원 조작 경로에 들어오면 안 된다 — 게이트를 여기서 통과시킨다.
  const gate = await requireActiveUser();
  if (!gate.ok) return null;
  return { ...(await userCoderFor({ userId: gate.userId, email: gate.email })), isAdmin: gate.profile.role === "admin" };
}

// 공급자는 프로세스 전역으로 하나만 둔다 — 요청마다 새로 만들면 캐시가 없는 것과 같아서
// 매 요청이 로그인 한 번씩을 유발한다.
let cachedProvider: { key: string; provider: ReturnType<typeof makeAdminTokenProvider> } | null = null;
function adminTokenProvider(baseUrl: string, email: string, password: string) {
  const key = `${baseUrl}|${email}`;
  if (!cachedProvider || cachedProvider.key !== key) {
    cachedProvider = { key, provider: makeAdminTokenProvider({ baseUrl, email, password }) };
  }
  return cachedProvider.provider;
}

// 관리자 화면(전체 워크스페이스 조회, 타인 정지/삭제)이 쓰는 관리자 자격 클라이언트.
// 캐시된 토큰 공급자를 재사용한다 — 요청마다 새로 만들면 매 요청이 로그인 한 번씩을 유발한다.
export function adminCoder(): { coder: CoderAdminClient; baseUrl: string } {
  const env = serverEnv();
  const tokens = adminTokenProvider(env.CODER_URL, env.CODER_ADMIN_EMAIL, env.CODER_ADMIN_PASSWORD);
  return {
    coder: makeCoderAdminClient({
      baseUrl: env.CODER_URL,
      getToken: () => tokens.getToken(),
      onUnauthorized: () => tokens.invalidate(),
    }),
    baseUrl: env.CODER_URL,
  };
}
