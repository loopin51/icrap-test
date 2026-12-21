import { NextResponse } from "next/server";
import { coderPublicUrl } from "@/lib/env";
import { redeemOpenTicket } from "@/lib/coder/open-ticket";
import { readEffectiveStatus } from "@/lib/admin/profiles";
import { userCoderFor } from "@/lib/http";
import { listWorkspaceViews } from "@/lib/workspaces";
import { upstreamFailure } from "@/lib/http-errors";

// 공개 Coder 호스트(coder.example.test)의 이 경로만 NPM 이 포털로 넘긴다. 워크스페이스 열기와 `coder login` 용 세션 발급(/coder-cli)이 함께 쓴다. 포털 세션 쿠키가 없는 곳이라
// 신원은 티켓이 전부다(lib/coder/open-ticket). 티켓을 Coder 세션 쿠키로 바꿔 **이 호스트에만** 심는다.
// ⚠️ 경로 이름은 Coder 의 어떤 경로와도 겹치면 안 된다(/api, /@, /login … 은 Coder 것이다).
// ⚠️ 폴더 이름을 `_` 로 시작하지 말 것 — Next.js 가 private 폴더로 보고 라우팅하지 않는다.
const COOKIE_MAX_AGE_S = 60 * 60 * 24;
// ⚠️ 필수. 파라미터 없는 GET 라우트라 Next.js 가 빌드 때 정적으로 미리 만든다 — 그 시점엔 CODER_PUBLIC_URL 이
//    없어 404 가 굳었다(2026-09-29 실측: prerender-manifest 의 initialStatus 404). 단위 테스트로는 안 잡힌다.
export const dynamic = "force-dynamic";

function expired(): NextResponse {
  return new NextResponse(
    "링크가 만료됐거나 이미 쓰였습니다. 포털로 돌아가 워크스페이스의 '열기' 를 다시 누르세요.",
    { status: 400, headers: { "content-type": "text/plain; charset=utf-8" } },
  );
}

export async function GET(req: Request) {
  const pub = coderPublicUrl();
  if (!pub) return NextResponse.json({ error: "not found" }, { status: 404 });
  // 공개 Coder 호스트로 들어온 요청만 받는다. 포털 호스트에서 이 경로를 부르면 쿠키가 엉뚱한 곳에 심긴다.
  if (req.headers.get("host") !== new URL(pub).host) return NextResponse.json({ error: "not found" }, { status: 404 });

  const t = redeemOpenTicket(new URL(req.url).searchParams.get("t"));
  if (!t) return expired();
  // 티켓을 받은 뒤(최대 60초) 정지·만료됐을 수 있다. 쓰기 없이 다시 확인하고, 못 읽으면 닫는다.
  const status = await readEffectiveStatus(t.userId).catch(() => "no_profile" as const);
  if (status !== "active") return NextResponse.json({ error: "inactive" }, { status: 403 });

  try {
    const ctx = await userCoderFor({ userId: t.userId, email: t.email });
    // CLI 로그인 티켓은 워크스페이스를 보지 않는다. 목적지는 고정 경로(/cli-auth)라 열린 리다이렉트가 아니다.
    let dest: string;
    if (t.purpose === "cli") {
      dest = `${pub}/cli-auth`;
    } else {
      const target = (await listWorkspaceViews(ctx.coder, pub)).find((w) => w.id === t.workspaceId);
      if (!target) return NextResponse.json({ error: "not found" }, { status: 404 });
      dest = target.url;
    }
    const res = NextResponse.redirect(dest, 302);
    res.cookies.set("coder_session_token", await ctx.getToken(), {
      path: "/",
      httpOnly: true,
      sameSite: "lax",
      // 공개 경로는 HTTPS(NPM 이 TLS 를 끝낸다)라 Secure 를 붙인다. 도메인은 지정하지 않는다 — 이 호스트 전용.
      secure: true,
      maxAge: COOKIE_MAX_AGE_S,
    });
    return res;
  } catch (e) {
    return upstreamFailure("lab-portal/open", e, { error: "open_failed", status: 502, detail: "워크스페이스를 열지 못했습니다. 포털로 돌아가 다시 시도하세요." });
  }
}
