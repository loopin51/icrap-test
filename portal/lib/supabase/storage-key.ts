// supabase-js(2.45.4)의 기본 저장 키 규칙을 복제한다: SupabaseClient 가
// `sb-${new URL(authUrl).hostname.split('.')[0]}-auth-token` 을 쓴다. PKCE verifier 쿠키는
// `${이 키}-code-verifier` 다. next 를 import 하지 않는 파일로 둔 이유는 테스트가 라이브러리 실물과
// 대조할 수 있게 하기 위해서다(tests/unit/supabase-storage-key.test.ts).
export function authStorageKey(supabaseUrl: string): string {
  return `sb-${new URL(supabaseUrl).hostname.split(".")[0]}-auth-token`;
}
