import { createServerClient, type CookieMethodsServer } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

export async function middleware(req: NextRequest) {
  const res = NextResponse.next({ request: req });
  const sb = createServerClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!, {
    // 타입은 lib/supabase/server.ts 처럼 라이브러리에서 받는다(@supabase/supabase-js 2.119 와 함께 쓰면 오버로드 추론이 풀린다).
    cookies: {
      getAll: () => req.cookies.getAll(),
      setAll: (list) => list.forEach(({ name, value, options }) => res.cookies.set(name, value, options)),
    } satisfies CookieMethodsServer,
  });
  const { data: { user } } = await sb.auth.getUser();
  const path = req.nextUrl.pathname;
  if (!user && (path.startsWith("/dashboard") || path.startsWith("/cluster"))) {
    const url = req.nextUrl.clone(); url.pathname = "/login";
    return NextResponse.redirect(url);
  }
  return res;
}
// F5: /admin·/account·/jobs 는 서버 컴포넌트라 쿠키를 못 쓴다(setAll 이 조용히 삼킴, lib/supabase/server.ts).
// 미들웨어가 이 경로들에서도 돌아야 갱신 토큰 회전분이 저장되고, 이 화면에만 머무는 세션이
// 끊기지 않는다. 진입 차단(리다이렉트)은 여기서 넓히지 않는다 — layout·page 가 이미 한다.
export const config = { matcher: ["/dashboard/:path*", "/cluster/:path*", "/admin/:path*", "/account", "/jobs/:path*", "/api/:path*"] };
