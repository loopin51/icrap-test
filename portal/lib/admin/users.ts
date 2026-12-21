import { getPool } from "@/lib/db";
import { effectiveStatus, expiresAtToIso, type EffectiveStatus } from "@/lib/admin/profiles";
import { withAudit } from "@/lib/admin/audit";

export interface AdminUserView {
  userId: string;
  email: string;
  displayName: string | null;
  studentId: string | null;
  role: "researcher" | "admin";
  status: EffectiveStatus;
  rawStatus: string | null;
  expiresAt: string | null;
  hasCoderIdentity: boolean;
  createdAt: string;
  coderUserId: string | null;
  team: string | null;
}

export class AdminGuardError extends Error {
  code: "self" | "last_admin" | "not_found";
  constructor(code: "self" | "last_admin" | "not_found", message: string) {
    super(message);
    this.name = "AdminGuardError";
    this.code = code;
  }
}

// 왼쪽이 auth.users 인 것이 중요하다 — 프로필이 아직 없는 사용자도 반드시 보여야 한다.
// coder_identity 가 비어 있는 것은 정상이다(첫 로그인 때 만들어진다).
const LIST_SQL = `
  select u.id, u.email, u.created_at,
         p.role, p.status, p.expires_at, p.display_name, p.student_id,
         (ci.user_id is not null) as has_coder, ci.coder_user_id,
         tm.team
  from auth.users u
  left join platform.profiles p on p.user_id = u.id
  left join platform.coder_identity ci on ci.user_id = u.id
  left join platform.team_membership tm on tm.user_id = u.id
  order by u.created_at asc
`;

export async function listUsers(): Promise<AdminUserView[]> {
  const { rows } = await getPool().query(LIST_SQL);
  return rows.map((r: Record<string, unknown>) => ({
    userId: String(r.id),
    email: String(r.email ?? ""),
    displayName: (r.display_name as string | null) ?? null,
    studentId: (r.student_id as string | null) ?? null,
    role: ((r.role as string | null) ?? "researcher") as "researcher" | "admin",
    status: effectiveStatus({ status: (r.status as string | null) ?? null, expires_at: (r.expires_at as string | null) ?? null }),
    rawStatus: (r.status as string | null) ?? null,
    expiresAt: expiresAtToIso(r.expires_at as string | Date | number | null | undefined),
    hasCoderIdentity: Boolean(r.has_coder),
    createdAt: new Date(r.created_at as string).toISOString(),
    coderUserId: (r.coder_user_id as string | null) ?? null,
    team: (r.team as string | null | undefined) ?? null,
  }));
}

// 유효한 관리자만 센다. 정지되거나 만료된 admin 은 실제로 들어올 수 없으므로 세면 안 된다.
// updateUser(강등 판정)와 lib/admin/delete-user.ts(삭제 판정)가 이 함수를 공유한다 —
// "무엇이 유효한 관리자인가" 는 이미 한 번 바뀐 적 있는 기준(Task 6, 만료 포함으로 확장)
// 이라 갈라 두면 다음 변경 때 한쪽만 고쳐져 "강등은 막는데 삭제는 통과" 하는 비대칭이 생긴다.
const COUNT_ADMINS_SQL = `
  select count(*)::int as n from platform.profiles
  where role = 'admin' and status = 'active' and (expires_at is null or expires_at > now())
`;

export type AdminRow = { role: string; status: string | null; expires_at: string | Date | number | null };
// pg 의 PoolClient 와 Pool 이 모두 만족하는 최소 모양. 행 타입은 호출부가 읽는 열만 믿는다.
export type Queryable = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> }; // eslint-disable-line @typescript-eslint/no-explicit-any

export async function countValidAdmins(q: Queryable = getPool()): Promise<number> {
  const { rows } = await q.query(COUNT_ADMINS_SQL);
  return rows[0]?.n ?? 0;
}

/**
 * "이 변경이 대상을 유효한 관리자에서 탈락시키는가" 의 단일 판정. updateUser(강등·정지·만료)와
 * delete-user(삭제)가 공유한다 — 삭제는 `afterValid=false` 인 변경이다. 갈라 두면 한쪽만 "정지된
 * admin 은 유효한 관리자가 아니다" 를 알게 된다(2026-10 리뷰 #13).
 */
export function isValidAdminRow(row: AdminRow): boolean {
  return row.role === "admin" && effectiveStatus(row as { status: string | null; expires_at: string | Date | null }) === "active";
}

// 마지막 관리자 판정과 그에 따른 쓰기를 한 번에 한 건씩만 하게 하는 advisory lock 키. 판정(개수 읽기)과
// 쓰기가 분리돼 있으면 두 관리자가 서로를 동시에 강등·삭제할 때 각자 n=2 를 보고 둘 다 통과해
// 유효한 관리자가 0명이 된다(2026-10 리뷰 #12).
const LAST_ADMIN_LOCK = "platform.last-admin";

/**
 * 관리자 수에 영향을 줄 수 있는 변경을 직렬화한다. 잠금은 트랜잭션 끝(커밋·롤백)에 풀린다.
 * `fn` 안에서 새로 읽는 값(READ COMMITTED 라 문장마다 최신)으로 판정하고, 같은 `q` 로 쓴다.
 *
 * ⚠️ 이 잠금 안에서는 대상 행에 `for update` 를 걸지 말 것 — 삭제는 GoTrue 가 다른 연결에서
 * auth.users 를 지우며 profiles 를 cascade 로 지우는데, 우리가 그 행을 잠가 두면 서로 기다린다.
 * advisory lock 하나로 이 경로의 쓰기는 이미 직렬화된다.
 */
export async function withAdminLock<T>(fn: (q: Queryable) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query("begin");
    await client.query("select pg_advisory_xact_lock(hashtext($1))", [LAST_ADMIN_LOCK]);
    const out = await fn(client);
    await client.query("commit");
    return out;
  } catch (e) {
    await client.query("rollback").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

export interface UpdateUserResult {
  coderUserId: string | null;
  email: string;
  before: EffectiveStatus;
  after: EffectiveStatus;
}

export async function updateUser(
  actorUserId: string,
  actorEmail: string,
  targetUserId: string,
  patch: { role?: "researcher" | "admin"; status?: "pending" | "active" | "suspended"; expiresAt?: string | null },
): Promise<UpdateUserResult> {
  // 자기 자신의 역할·상태·만료일은 바꿀 수 없다.
  if (actorUserId === targetUserId) {
    throw new AdminGuardError("self", "자기 자신의 권한은 바꿀 수 없습니다.");
  }

  const db = getPool();
  const { rows } = await db.query(
    `select p.role, p.status, p.expires_at, ci.coder_user_id, u.email
     from platform.profiles p
     left join platform.coder_identity ci on ci.user_id = p.user_id
     left join auth.users u on u.id = p.user_id
     where p.user_id = $1`,
    [targetUserId],
  );
  if (rows.length === 0) throw new AdminGuardError("not_found", "대상을 찾을 수 없습니다.");
  const before = rows[0] as { role: string; status: string | null; expires_at: string | Date | null };

  // 관리자가 0명이 되는 변경은 거부한다. 판정 기준은 "이 변경이 대상을 유효한 관리자에서
  // 탈락시키는가" — role/status 뿐 아니라 expiresAt 만 바꿔도 effectiveStatus 가 expired 로
  // 넘어가면 실질적으로 같은 효과이므로, 변경 전/후 effectiveStatus 를 각각 계산해 비교한다.
  // patch.expiresAt 은 null 을 명시적으로 넣을 수 있으므로 `??` 가 아니라
  // `!== undefined` 로 판정해야 한다(그래야 null 이 "값을 지운다"로 반영된다).
  const wasValidAdmin = isValidAdminRow(before);
  const roleAfter = patch.role !== undefined ? patch.role : before.role;
  const statusAfter = patch.status !== undefined ? patch.status : before.status;
  const expiresAtAfter = patch.expiresAt !== undefined ? patch.expiresAt : before.expires_at;
  const isValidAdminAfter =
    roleAfter === "admin" && effectiveStatus({ status: statusAfter, expires_at: expiresAtAfter }) === "active";
  const demoting = wasValidAdmin && !isValidAdminAfter;
  // 여기서의 검사는 빠른 거절용이다(감사 행 없이 막는다). 권위 있는 판정은 아래 withAdminLock 안에서
  // 다시 한다 — 이 읽기와 쓰기 사이에 다른 관리자가 끼어들 수 있다.
  if (demoting) {
    const n = await countValidAdmins();
    if (n <= 1) {
      throw new AdminGuardError("last_admin", "마지막 관리자는 강등하거나 정지할 수 없습니다.");
    }
  }

  const sets: string[] = [];
  const params: unknown[] = [targetUserId];
  if (patch.role !== undefined) { params.push(patch.role); sets.push(`role = $${params.length}`); }
  if (patch.status !== undefined) { params.push(patch.status); sets.push(`status = $${params.length}`); }
  if (patch.expiresAt !== undefined) { params.push(patch.expiresAt); sets.push(`expires_at = $${params.length}`); }

  const coderUserId = (rows[0].coder_user_id as string | null) ?? null;
  const email = String(rows[0].email ?? "");
  const beforeStatus = effectiveStatus(before);
  const afterStatus = effectiveStatus({ status: statusAfter, expires_at: expiresAtAfter });

  if (sets.length === 0) {
    return { coderUserId, email, before: beforeStatus, after: afterStatus };
  }

  await withAudit(
    {
      actorUserId,
      action: "update_user",
      targetType: "user",
      targetId: targetUserId,
      // F9: actorEmail 을 모든 감사 기록에 남긴다 — audit_log.actor_user_id 는
      // on delete set null 이라, 관리자를 지우면 그 사람이 남긴 모든 감사 행의 행위자가
      // 한꺼번에 null 이 된다. 이메일은 그때도 남는다.
      detail: { ...(patch as Record<string, unknown>), actorEmail },
    },
    async () => {
      if (!demoting) {
        // 유효한 관리자를 줄이지 않는 변경은 직렬화할 이유가 없다.
        await db.query(`update platform.profiles set ${sets.join(", ")} where user_id = $1`, params);
        return;
      }
      await withAdminLock(async (q) => {
        // 잠금을 잡은 뒤 대상 행을 다시 읽어 같은 판정을 한다. 그 사이 대상이 이미 유효한 관리자가
        // 아니게 됐다면 이 변경은 관리자 수를 줄이지 않으므로 통과시킨다(검사할 것이 없다).
        const { rows: fresh } = await q.query(
          `select role, status, expires_at from platform.profiles where user_id = $1`,
          [targetUserId],
        );
        if (fresh.length === 0) throw new AdminGuardError("not_found", "대상을 찾을 수 없습니다.");
        if (isValidAdminRow(fresh[0])) {
          if ((await countValidAdmins(q)) <= 1) {
            throw new AdminGuardError("last_admin", "마지막 관리자는 강등하거나 정지할 수 없습니다.");
          }
        }
        await q.query(`update platform.profiles set ${sets.join(", ")} where user_id = $1`, params);
      });
    },
  );

  return { coderUserId, email, before: beforeStatus, after: afterStatus };
}
