import type { Pool, PoolClient } from "pg";
import { getPool } from "@/lib/db";
import { adminEmails } from "@/lib/env";
import { withAudit } from "@/lib/admin/audit";

export { effectiveStatus, type EffectiveStatus } from "@/lib/admin/effective-status";
import { effectiveStatus, type EffectiveStatus } from "@/lib/admin/effective-status";

export interface Profile {
  userId: string;
  role: "researcher" | "admin";
  status: string;
  expiresAt: string | null;
  displayName: string | null;
  /** ensureProfile 만 채운다(/api/v1 토큰 게이트는 읽지 않는다). */
  studentId?: string | null;
}


/**
 * DB 의 expires_at(timestamptz)을 화면·응답용 ISO 문자열로 바꾼다. 던지지 않는다.
 *
 * ⚠️ Postgres 는 'infinity'/'-infinity' 를 저장하고 pg 는 그것을 Infinity/-Infinity 로 돌려준다.
 * `new Date(Infinity).toISOString()` 은 RangeError 라, 그런 행이 하나만 있어도 목록 전체(사람·팀·
 * 게이트의 ensureProfile)가 죽는다. 라우트가 입력을 검증하지만(isParseableTimestamp) 이미 저장된
 * 값에 대한 방어선도 따로 둔다. `new Date(±Infinity)` 는 Invalid Date 라 effectiveStatus 가 이미
 * "expired" 로 닫는다 — 화면도 같은 방향이어야 하므로 비유한 값은 epoch(이미 지난 시각)로 보인다.
 * 관리자가 만료일을 다시 정하면(PATCH) 정상으로 돌아온다.
 */
export function expiresAtToIso(v: string | Date | number | null | undefined): string | null {
  if (v === null || v === undefined) return null;
  const t = new Date(v).getTime();
  if (Number.isFinite(t)) return new Date(t).toISOString();
  return new Date(0).toISOString();
}

/** 라우트용: 입력 expiresAt 이 JS 가 읽을 수 있는 시각인가. Postgres 는 받아도 JS 는 못 읽는 값이 있다(F4). */
export function isParseableTimestamp(v: unknown): v is string {
  return typeof v === "string" && Number.isFinite(Date.parse(v));
}

/**
 * 로그인 직후에 부른다. 행이 없으면 만들고, 이메일이 PORTAL_ADMIN_EMAILS 에 있으면
 * admin/active 를 보장한다. env 는 씨앗일 뿐 원천이 아니다 — 목록에서 이름을 빼도 DB 의
 * admin 은 남는다. 반대로 화면에서 실수로 마지막 관리자를 강등해도 여기서 복구되므로
 * 잠겨서 못 들어가는 사고가 구조적으로 막힌다.
 *
 * ⚠️ 씨앗은 이메일 문자열만 믿는다 — 그 이메일의 주인임이 증명된 계정(GitHub 확인 이메일, 관리자 초대,
 * 관리자가 직접 만든 계정)에만 맞다. 이메일 가입 신청(/signup)은 소유 증명이 없어서(확인 메일이 안 나가고
 * 관리자 승인이 본인 확인이다) 아직 계정이 없는 씨앗 이메일을 먼저 신청해 관리자가 되는 길이 있었다.
 * 그래서 /signup 이 계정에 `app_metadata.self_signup` 을 붙이고(관리 API 로만 쓸 수 있다 — user_metadata
 * 와 달리 사용자가 못 바꾼다), 여기서 그 표식이 있으면 씨앗 승격을 건너뛰어 일반 pending 으로 둔다.
 */
export async function ensureProfile(
  userId: string,
  email: string,
  provider?: string,
  appMetadata?: Record<string, unknown> | null,
): Promise<Profile> {
  const db = getPool();
  const seed = appMetadata?.self_signup !== true && adminEmails().includes(email.trim().toLowerCase());
  if (seed) {
    // F2: 씨앗 관리자는 /api/cluster 의 5초 폴링 경로에 함께 얹힌다(requireActiveUser 를
    // 통해). 매번 UPDATE 하면 탭 하나당 분당 12회 쓰기가 된다 — 먼저 읽고, 씨앗 기대치
    // (admin/active/expires_at null)와 다를 때만 쓴다. 없는 행도 "다르다" 로 취급한다.
    const { rows: existing } = await db.query(
      `select role, status, expires_at from platform.profiles where user_id = $1`,
      [userId],
    );
    const row = existing[0];
    const matchesSeed = row && row.role === "admin" && row.status === "active" && row.expires_at === null;
    if (!matchesSeed) {
      await db.query(
        `insert into platform.profiles (user_id, role, status)
         values ($1, 'admin', 'active')
         on conflict (user_id) do update set role = 'admin', status = 'active', expires_at = null`,
        [userId],
      );
    }
  } else {
    // 여기서 행이 새로 생기는 것은 자가 가입뿐이다(GitHub OAuth 첫 로그인, 또는 GoTrue 의
    // /auth/v1/signup 직접 호출) — 초대는 invite.ts 가 먼저 행을 넣는다. status 를 지정하지 않으므로
    // 0003 의 기본값 pending 이 붙는다. 먼저 읽는 이유는 둘이다: 감사 기록을 삽입보다 먼저 써야
    // 하고, 이 함수는 /api/cluster 5초 폴링 경로라 평상시 쓰기 시도를 없애야 한다.
    const { rows: existing } = await db.query(`select 1 from platform.profiles where user_id = $1`, [userId]);
    if (existing.length === 0) {
      await withAudit(
        {
          actorUserId: userId,
          action: "self_signup_pending",
          targetType: "user",
          targetId: userId,
          detail: { email, actorEmail: email, provider: provider ?? "unknown" },
        },
        async () => {
          await db.query(
            `insert into platform.profiles (user_id) values ($1) on conflict (user_id) do nothing`,
            [userId],
          );
        },
      );
    }
  }
  const { rows } = await db.query(
    `select user_id, role, status, expires_at, display_name, student_id from platform.profiles where user_id = $1`,
    [userId],
  );
  const r = rows[0];
  return {
    userId: r.user_id,
    role: r.role,
    status: r.status,
    expiresAt: expiresAtToIso(r.expires_at),
    displayName: r.display_name,
    studentId: r.student_id ?? null,
  };
}

// 읽기 전용 상태 확인. ensureProfile 과 달리 쓰지 않는다 — 포털 세션 쿠키가 없는 경로(공개 Coder 호스트의
// "열기" 티켓 교환)에서 "그 사이 정지·만료되지 않았는가" 만 다시 본다. 행이 없거나 못 읽으면 닫는다.
// 트랜잭션을 쥔 쪽(터미널 로그인 poll)은 자기 연결을 넘긴다 — 풀에서 두 번째 연결을 기다리면 풀이 고갈될 수 있다.
export async function readEffectiveStatus(userId: string, db: Pool | PoolClient = getPool()): Promise<EffectiveStatus> {
  const { rows } = await db.query(`select status, expires_at from platform.profiles where user_id = $1`, [userId]);
  const row = rows[0] as { status: string | null; expires_at: string | Date | null } | undefined;
  return row ? effectiveStatus(row) : "no_profile";
}
