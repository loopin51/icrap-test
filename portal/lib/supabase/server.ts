import { createServerClient, type CookieMethodsServer } from "@supabase/ssr";
import { cookies } from "next/headers";
import { supabasePublicUrl } from "@/lib/env";
import { authStorageKey } from "@/lib/supabase/storage-key";

// 반환 타입을 CookieMethodsServer 로 선언해 setAll 파라미터 타입을 라이브러리에서 받는다 —
// 직접 적으면 options 타입이 next 의 cookies().set 과 어긋난다.
function cookieAdapter(): CookieMethodsServer {
  const store = cookies();
  return {
    getAll: () => store.getAll(),
    setAll: (list) => {
      try { list.forEach(({ name, value, options }) => store.set(name, value, options)); } catch { /* server component */ }
    },
  };
}

export function createServerSupabase() {
  return createServerClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!, { cookies: cookieAdapter() });
}

/**
 * GitHub 로그인 시작 전용. authorize URL 은 브라우저가 따라가야 하므로 공개 주소로 만든다.
 * ⚠️ 쿠키 이름은 내부 주소(SUPABASE_URL) 기준으로 고정한다. 안 그러면 PKCE verifier 가
 * `sb-100-auth-token-code-verifier` 에 저장되고, 콜백의 createServerSupabase() 는
 * `sb-supabase-kong-auth-token-code-verifier` 를 찾아 코드 교환이 반드시 실패한다.
 * @supabase/ssr 0.5.1 은 cookieOptions.name 을 쿠키 속성에서 지우므로 이름이 다른 쿠키로 새지 않는다.
 * 공개 주소가 설정되지 않았으면 null — 호출부가 "설정되지 않음" 안내로 돌려보낸다.
 */
export function createOAuthStartSupabase() {
  const publicUrl = supabasePublicUrl();
  if (!publicUrl) return null;
  return createServerClient(publicUrl, process.env.SUPABASE_ANON_KEY!, {
    cookieOptions: { name: authStorageKey(process.env.SUPABASE_URL!) },
    cookies: cookieAdapter(),
  });
}
