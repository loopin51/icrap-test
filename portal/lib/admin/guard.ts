import { NextResponse } from "next/server";
import { redirect } from "next/navigation";
import { createServerSupabase } from "@/lib/supabase/server";
import { ensureProfile, effectiveStatus, type Profile, type EffectiveStatus } from "@/lib/admin/profiles";

export type GateResult =
  | { ok: true; userId: string; email: string; profile: Profile }
  | { ok: false; reason: "unauthenticated" | "inactive" | "not_admin"; status?: EffectiveStatus };

/**
 * 인증 + 유효 상태. 유효 상태 검사는 관리자 화면만의 것이 아니다 — 만료된 임시 계정은
 * /dashboard 도 쓸 수 없어야 한다.
 */
export async function requireActiveUser(): Promise<GateResult> {
  const sb = createServerSupabase();
  const { data: { user } } = await sb.auth.getUser();
  if (!user?.email) return { ok: false, reason: "unauthenticated" };

  let profile: Profile;
  try {
    profile = await ensureProfile(user.id, user.email, user.app_metadata?.provider, user.app_metadata);
  } catch {
    // 닫는 쪽으로 넘어진다. 읽기 실패를 이유로 열어 주면 그것이 곧 우회로가 된다.
    return { ok: false, reason: "inactive" };
  }

  const status = effectiveStatus({ status: profile.status, expires_at: profile.expiresAt });
  if (status !== "active") return { ok: false, reason: "inactive", status };
  return { ok: true, userId: user.id, email: user.email, profile };
}

export async function requireAdmin(): Promise<GateResult> {
  const base = await requireActiveUser();
  if (!base.ok) return base;
  if (base.profile.role !== "admin") return { ok: false, reason: "not_admin" };
  return base;
}

/**
 * 관리자 서버 컴포넌트(페이지)용: 통과하면 게이트 결과를 돌려주고, 아니면 layout 과 같은 곳으로
 * redirect 한다(던진다 — 이후 코드는 실행되지 않는다).
 *
 * ⚠️ 모든 app/admin/** 페이지가 데이터를 읽기 **전에** 스스로 불러야 한다. layout 의 게이트만으로는
 * 부족하다 — App Router 는 클라이언트 이동에서 공유 layout 을 다시 렌더하지 않고, 조작된 RSC 요청이
 * layout 을 이미 렌더한 것으로 표시하면 건너뛴다. 또 layout 과 page 는 병렬로 렌더되므로 layout 이
 * redirect 하는 경우에도 page 의 쿼리는 이미 돌고 있을 수 있다. layout 게이트는 화면 껍데기용이고,
 * 데이터를 지키는 것은 이 함수다.
 */
export async function requireAdminPage(): Promise<Extract<GateResult, { ok: true }>> {
  const gate = await requireAdmin();
  if (!gate.ok) {
    if (gate.reason === "unauthenticated") redirect("/login");
    // layout 과 같다 — 비활성·비관리자는 조용히 되돌린다. 관리자 화면의 존재를 알릴 이유가 없다.
    redirect("/dashboard");
  }
  return gate;
}

/**
 * API 라우트용: 게이트 실패를 상태 코드로 바꾼다.
 * 실패한 게이트만 받는다 — 그래야 반환 타입이 항상 NextResponse 이고, 호출부에서
 * `if (!gate.ok) return gateResponse(gate);` 한 줄 뒤로 gate 가 ok:true 로 좁혀진다.
 */
export function gateResponse(gate: Extract<GateResult, { ok: false }>): NextResponse {
  if (gate.reason === "unauthenticated") return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  return NextResponse.json({ error: gate.reason }, { status: 403 });
}

/**
 * 서버 컴포넌트용: 게이트 실패를 로그인 화면 주소로 바꾼다.
 * 승인 대기(pending)를 정지·만료와 가르는 이유 — GitHub 로 막 가입한 사람에게 "관리자가 정지시킨
 * 상태" 라고 보이면 안 된다. 상태를 모르면(프로필 읽기 실패) 닫는 쪽 문구로 넘어진다.
 */
export function loginRedirectFor(gate: Extract<GateResult, { ok: false }>): string {
  if (gate.reason === "unauthenticated") return "/login";
  return gate.status === "pending" ? "/login?reason=pending" : "/login?reason=inactive";
}

// `userCoderFailureResponse` 는 이 파일에 두지 않는다 — `lib/admin/guard-recheck.ts` 참고.
