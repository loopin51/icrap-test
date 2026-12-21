import { NextResponse } from "next/server";
import { requireAdmin, gateResponse } from "@/lib/admin/guard";
import { upstreamFailure } from "@/lib/http-errors";
import { AdminGuardError } from "@/lib/admin/users";
import { resetPassword } from "@/lib/admin/reset-password";

type Ctx = { params: { id: string } };

/**
 * 관리자가 다른 사용자의 비밀번호를 새 임시값으로 재설정한다.
 *
 * 형제 라우트의 PATCH 에 필드를 더하지 않고 하위 경로로 둔 이유: PATCH 는 platform.profiles
 * 의 필드를 고치는 일이고 이것은 GoTrue 자격증명을 바꾸는 다른 일이다. 경로가 갈라져 있으면
 * 감사 로그와 접근 제어를 읽을 때 둘을 구분하기 쉽다.
 */
export async function POST(_req: Request, { params }: Ctx) {
  const gate = await requireAdmin();
  if (!gate.ok) return gateResponse(gate);
  try {
    const out = await resetPassword(gate.userId, gate.email, params.id);
    // 새 비밀번호는 이 응답에만 실린다 — 화면이 1회 표시하고 버린다.
    return NextResponse.json(out);
  } catch (e) {
    if (e instanceof AdminGuardError) return NextResponse.json({ error: e.code, detail: e.message }, { status: 409 });
    return upstreamFailure("api/admin/users/[id]/reset-password", e, { error: "reset_failed", status: 500, detail: "비밀번호를 재설정하지 못했습니다. 서버 로그를 확인하세요." });
  }
}
