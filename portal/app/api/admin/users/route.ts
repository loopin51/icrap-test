import { NextResponse } from "next/server";
import { requireAdmin, gateResponse } from "@/lib/admin/guard";
import { upstreamFailure } from "@/lib/http-errors";
import { isParseableTimestamp } from "@/lib/admin/profiles";
import { listUsers } from "@/lib/admin/users";
import { inviteUser } from "@/lib/admin/invite";
import { adminCoder } from "@/lib/http";
import { reconcileCoderStatus } from "@/lib/admin/coder-sync";

export async function GET() {
  const gate = await requireAdmin();
  if (!gate.ok) return gateResponse(gate);
  try {
    const users = await listUsers();
    const { degraded } = await reconcileCoderStatus(adminCoder().coder, users, gate.userId, gate.email);
    return NextResponse.json({ users, degraded });
  } catch (e) {
    return upstreamFailure("api/admin/users", e, { error: "list_failed", status: 500, detail: "사람 목록을 불러오지 못했습니다. 서버 로그를 확인하세요." });
  }
}

export async function POST(req: Request) {
  const gate = await requireAdmin();
  if (!gate.ok) return gateResponse(gate);
  const body = (await req.json().catch(() => ({}))) as { email?: string; displayName?: string; expiresAt?: string | null };
  if (!body.email) return NextResponse.json({ error: "email required" }, { status: 400 });
  // PATCH 와 같은 검증이고, 계정을 만들기 **전에** 해야 한다. 'infinity' 는 저장돼 목록 전체를 깨고,
  // Postgres 가 거부하는 값은 GoTrue 계정이 만들어진 뒤 프로필 INSERT 가 실패해 임시 비밀번호를 잃은
  // 고아 계정을 남긴다.
  if (body.expiresAt !== undefined && body.expiresAt !== null && !isParseableTimestamp(body.expiresAt)) {
    return NextResponse.json({ error: "bad expiresAt" }, { status: 400 });
  }
  try {
    const out = await inviteUser(gate.userId, gate.email, {
      email: body.email,
      displayName: body.displayName,
      expiresAt: body.expiresAt ?? null,
    });
    // 임시 비밀번호는 이 응답에만 실린다 — 화면이 1회 표시하고 버린다.
    return NextResponse.json(out, { status: 201 });
  } catch (e) {
    // F10: GoTrue 중복 이메일은 서버 오류(500)가 아니라 충돌(409)이다 — 재초대를 시도한
    // 관리자에게 "이미 있는 계정" 이라는 사실을 그대로 전달한다.
    const status = (e as { status?: number }).status;
    const code = (e as { code?: string }).code;
    if (status === 422 || code === "email_exists") {
      return upstreamFailure("api/admin/users", e, { error: "email_exists", status: 409, detail: "이미 있는 이메일입니다." });
    }
    return upstreamFailure("api/admin/users", e, { error: "invite_failed", status: 500, detail: "초대에 실패했습니다. 서버 로그를 확인하세요." });
  }
}
