import { NextResponse } from "next/server";
import { createServerSupabase } from "@/lib/supabase/server";
import { recordAuditQuietly } from "@/lib/admin/audit";
import { coderPublicUrl } from "@/lib/env";
import { isPublicPortalHost } from "@/lib/coder/public-host";

// 로그아웃은 supabase 세션만으로 끝나지 않는다: "열기"(/api/workspaces/[id]/open)가 브라우저에
// 심어둔 Coder 세션 쿠키까지 지워야 같은 브라우저에서 Coder 가 계속 열리지 않는다.
// ⚠️ 쿠키만 지운다 — 그 값은 포털이 보관 중인 per-user API 토큰이라, Coder 에서 폐기해버리면
//    포털 자신의 접근까지 끊긴다(다음 요청에서 401 재발급 경로가 돌긴 하지만 불필요한 비용).
//
// 공개 도메인에서는 Coder 쿠키가 포털과 **다른 호스트**(coder.example.test)에 심겨 있다(app/lab-portal/open).
// 포털 호스트의 응답으로는 그 쿠키를 지울 수 없으므로, 브라우저를 Coder 호스트의 /lab-portal/logout 으로
// 한 번 거쳐 보낸다 — 거기서 쿠키를 지우고 포털 /login 으로 돌려보낸다. 토큰을 폐기하지 않는 이유는 위와 같다.
export async function POST(req: Request) {
  const sb = createServerSupabase();
  // 누가 나갔는지는 나가기 전에 읽는다. 세션이 이미 없으면 남길 것이 없다.
  const { data: { user } } = await sb.auth.getUser();
  await sb.auth.signOut();
  if (user) {
    await recordAuditQuietly({
      actorUserId: user.id, action: "logout", targetType: "user", targetId: user.id,
      detail: { email: user.email, actorEmail: user.email },
    });
  }

  // NextResponse.redirect 는 절대 URL 만 받는다. 배포 호스트(dev 4001 / 라이브 4000 / 향후
  // Traefik 도메인)를 코드가 알 필요가 없도록 상대 Location 으로 직접 만든다.
  const publicCoder = coderPublicUrl();
  const viaCoderHost = publicCoder && isPublicPortalHost(req.headers.get("host"));
  const res = new NextResponse(null, { status: 303, headers: { location: viaCoderHost ? `${publicCoder}/lab-portal/logout` : "/login" } });
  res.cookies.set("coder_session_token", "", { path: "/", httpOnly: true, sameSite: "lax", maxAge: 0 });
  return res;
}
