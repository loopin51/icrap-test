import { NextResponse } from "next/server";
import { coderPublicUrl, supabasePublicUrl } from "@/lib/env";

// 공개 Coder 호스트(coder.example.test)의 이 경로도 NPM 이 포털로 넘긴다(/lab-portal/ 접두사 전체).
// 포털 로그아웃(/api/logout)이 브라우저를 여기로 보내면, "열기" 가 이 호스트에만 심은 Coder 세션 쿠키를
// 지우고 포털 로그인 화면으로 돌려보낸다 — 다른 호스트의 응답으로는 이 쿠키를 지울 수 없다.
// ⚠️ 쿠키만 지운다. 값은 포털이 보관 중인 per-user API 토큰이라 폐기하면 포털 접근까지 끊긴다(/api/logout 참고).
// ⚠️ 돌려보내는 곳은 요청이 아니라 설정(SUPABASE_PUBLIC_URL)에서만 고른다 — 열린 리다이렉트를 만들지 않는다.
// GET 이라 다른 사이트가 불러 로그아웃시킬 수 있지만, 지워지는 것은 쿠키 하나이고 다시 "열기" 하면 된다.
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const pub = coderPublicUrl();
  const portal = supabasePublicUrl();
  if (!pub || !portal) return NextResponse.json({ error: "not found" }, { status: 404 });
  // 공개 Coder 호스트로 들어온 요청만 받는다(open 라우트와 같다).
  if (req.headers.get("host") !== new URL(pub).host) return NextResponse.json({ error: "not found" }, { status: 404 });

  const res = new NextResponse(null, { status: 303, headers: { location: `${portal.replace(/\/+$/, "")}/login` } });
  // 지울 때는 심을 때와 같은 속성(path·secure·호스트 전용)이어야 브라우저가 같은 쿠키로 본다.
  res.cookies.set("coder_session_token", "", { path: "/", httpOnly: true, sameSite: "lax", secure: true, maxAge: 0 });
  return res;
}
