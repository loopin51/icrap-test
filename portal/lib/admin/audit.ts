import { getPool } from "@/lib/db";

export interface AuditEntry {
  /** 누가 했는지 모를 수도 있다(로그인 실패 — 계정이 없는 이메일일 수 있다). */
  actorUserId: string | null;
  action: string;
  targetType: "user" | "workspace" | "job";
  targetId: string;
  detail?: Record<string, unknown>;
}

export async function recordAudit(entry: AuditEntry): Promise<void> {
  await getPool().query(
    `insert into platform.audit_log (actor_user_id, action, target_type, target_id, detail)
     values ($1, $2, $3, $4, $5::jsonb)`,
    [entry.actorUserId, entry.action, entry.targetType, entry.targetId, JSON.stringify(entry.detail ?? {})],
  );
}

/**
 * 기록을 먼저 쓰고 나서 동작한다. 기록에 실패하면 동작도 하지 않는다.
 * 새로운 실패 모드가 생기는 것은 아니다 — 포털은 이미 로그인 단계에서 같은 Postgres 에
 * 의존하므로 그 DB 가 죽으면 어차피 아무것도 못 한다. 얻는 것은 "삭제는 됐는데 기록이
 * 없다" 는 상태가 원천적으로 불가능해진다는 점이다.
 *
 * 동작이 실패하면 기존 행을 고치지 않고 실패 행을 하나 더 쓴다 — 기록을 나중에 수정하는
 * 순간 감사 기록으로서의 값이 사라진다.
 */
export async function withAudit<T>(entry: AuditEntry, fn: () => Promise<T>): Promise<T> {
  await recordAudit(entry);
  try {
    return await fn();
  } catch (e) {
    // 실패 기록의 실패는 삼킨다 — 원래 오류를 가리면 진단이 불가능해진다.
    await recordAudit({
      ...entry,
      action: `${entry.action}_failed`,
      detail: { ...(entry.detail ?? {}), message: (e as Error).message },
    }).catch(() => {});
    throw e;
  }
}

/**
 * 이미 끝난 일을 덧붙여 남긴다(로그인·로그아웃·비밀번호 변경처럼 GoTrue 가 먼저 처리하는 동작).
 * 기록이 실패해도 그 동작을 되돌릴 수 없으므로 사용자 흐름을 막지 않고 로그만 남긴다.
 * 포털이 직접 실행하는 동작(삭제·발급 등)에는 쓰지 말 것 — 그쪽은 withAudit 으로 기록을 먼저 쓴다.
 */
export async function recordAuditQuietly(entry: AuditEntry): Promise<void> {
  try {
    await recordAudit(entry);
  } catch (e) {
    console.error(`[audit] ${entry.action} 기록 실패:`, (e as Error).message);
  }
}

/**
 * 같은 사람·같은 동작·같은 대상의 행이 최근 windowMs 안에 없을 때만 쓴다(반복 조회 — 자동 새로 고침이 감사를 채우지 않게).
 * 한 문장(insert … where not exists)이라 동시에 들어와도 대개 한 행이다. 실패는 던진다 — 호출자는 기록 없이 동작하지 않는다.
 * 돌려주는 값: 이번에 행을 썼는지.
 */
export async function recordAuditUnlessRecent(entry: AuditEntry, windowMs: number): Promise<boolean> {
  const r = await getPool().query(
    `insert into platform.audit_log (actor_user_id, action, target_type, target_id, detail)
     select $1::uuid, $2::text, $3::text, $4::text, $5::jsonb
     where not exists (
       select 1 from platform.audit_log
       where actor_user_id is not distinct from $1::uuid and action = $2::text and target_type = $3::text and target_id = $4::text
         and created_at > now() - make_interval(secs => $6::double precision)
     )`,
    [entry.actorUserId, entry.action, entry.targetType, entry.targetId, JSON.stringify(entry.detail ?? {}), windowMs / 1000],
  );
  return (r.rowCount ?? 0) > 0;
}
