import { NextResponse } from "next/server";
import { userCoder } from "@/lib/http";
import { listWorkspaceViews, coderBaseForHost } from "@/lib/workspaces";
import { CoderError } from "@/lib/coder/client";
import { upstreamFailure } from "@/lib/http-errors";
import { userCoderFailureResponse } from "@/lib/admin/guard-recheck";
import { coderPublicUrl } from "@/lib/env";
import { isPublicPortalHost } from "@/lib/coder/public-host";
import { issueOpenTicket } from "@/lib/coder/open-ticket";
import { recordAudit } from "@/lib/admin/audit";

// 포털이 만든 Coder 계정은 사용자가 모르는 랜덤 비밀번호를 쓴다(lib/identity.ts) — 사용자는
// Coder 에 직접 로그인할 수단이 없다. 그래서 "열기"는 이 라우트를 거쳐, 이미 봉인해 둔
// per-user 토큰을 Coder 가 인정하는 세션 쿠키로 심고 워크스페이스로 넘긴다.
// ⚠️ 쿠키는 포트를 구분하지 않지만 **호스트는 구분한다**. tailnet IP(100.100.1.10)와 MagicDNS
//    이름(lab-host)은 서로 다른 호스트라, 접속한 호스트를 그대로 따라가야 한다
//    — coderBaseForHost 참고. Traefik 으로 도메인을 나누면 공통 부모 도메인 쿠키가 필요해진다.
const COOKIE_MAX_AGE_S = 60 * 60 * 24;
const OPEN_FAILED = "워크스페이스를 열지 못했습니다. 잠시 뒤 다시 시도하세요.";

// "열기" 는 Coder 세션(24시간)을 건네는 동작이라 기록한다. 기록을 먼저 쓰고, 못 쓰면 열지 않는다(withAudit 과 같은 원칙).
function auditOpen(ctx: { userId: string; email: string }, w: { id: string; name: string }, via: "tailnet" | "public") {
  return recordAudit({
    actorUserId: ctx.userId, action: "open_workspace", targetType: "workspace", targetId: w.id,
    detail: { name: w.name, via, actorEmail: ctx.email },
  });
}

export async function GET(req: Request, { params }: { params: { id: string } }) {
  const ctx = await userCoder();
  if (!ctx) return userCoderFailureResponse();
  if (!/^[0-9a-fA-F-]{36}$/.test(params.id)) {
    return NextResponse.json({ error: "invalid workspace id" }, { status: 400 });
  }
  const publicCoder = coderPublicUrl();
  if (publicCoder && isPublicPortalHost(req.headers.get("host"))) {
    // 공개 도메인: 쿠키를 여기서 심지 않는다(호스트가 달라 Coder 로 안 간다). 본인 워크스페이스인지 확인한 뒤
    // 1회용 티켓을 들려 Coder 호스트의 /lab-portal/open 으로 보낸다 — 거기서 Coder 호스트 전용 쿠키를 심는다.
    try {
      const owned = (await listWorkspaceViews(ctx.coder, publicCoder)).find((w) => w.id === params.id);
      if (!owned) return NextResponse.json({ error: "not found" }, { status: 404 });
      await auditOpen(ctx, owned, "public");
      const ticket = issueOpenTicket({ userId: ctx.userId, email: ctx.email, workspaceId: params.id });
      return NextResponse.redirect(`${publicCoder}/lab-portal/open?t=${encodeURIComponent(ticket)}`, 302);
    } catch (e) {
      const status = e instanceof CoderError ? 502 : 500;
      return upstreamFailure("api/workspaces/[id]/open", e, { error: "open_failed", status, detail: OPEN_FAILED });
    }
  }
  try {
    // 리다이렉트 대상은 요청이 아니라 **본인 워크스페이스 목록**에서만 고른다 — 열린 리다이렉트와
    // 남의 워크스페이스로의 이동을 동시에 막는다.
    // 쿠키는 호스트 단위라, 사용자가 포털에 접속한 그 호스트로 Coder 를 열어야 세션이 따라간다.
    const base = coderBaseForHost(ctx.baseUrl, req.headers.get("host"));
    const target = (await listWorkspaceViews(ctx.coder, base)).find((w) => w.id === params.id);
    if (!target) return NextResponse.json({ error: "not found" }, { status: 404 });
    await auditOpen(ctx, target, "tailnet");

    const res = NextResponse.redirect(target.url, 302);
    res.cookies.set("coder_session_token", await ctx.getToken(), {
      path: "/",
      httpOnly: true,
      sameSite: "lax",
      // Coder 는 tailnet 위 평문 HTTP 로 서비스된다 — Secure 를 붙이면 쿠키가 전달되지 않는다.
      maxAge: COOKIE_MAX_AGE_S,
    });
    return res;
  } catch (e) {
    const status = e instanceof CoderError ? 502 : 500;
    return upstreamFailure("api/workspaces/[id]/open", e, { error: "open_failed", status, detail: OPEN_FAILED });
  }
}
