import { supabasePublicUrl } from "@/lib/env";

// 포털을 공개 도메인(SUPABASE_PUBLIC_URL 의 호스트)으로 연 요청인가. 그 경우 Coder 도 공개 주소로 가야 한다 —
// 같은 호스트의 30080 은 인터넷에서 닿지 않는다(Coder NodePort 는 tailnet IP 에만 열려 있다).
// 워크스페이스 "열기" 와 로그아웃이 같은 판정을 쓴다.
export function isPublicPortalHost(host: string | null): boolean {
  const pub = supabasePublicUrl();
  if (!pub || !host) return false;
  try { return new URL(pub).host === host; } catch { return false; }
}
