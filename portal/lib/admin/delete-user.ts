import { serviceClient } from "@/lib/admin/service-client";
import { getPool } from "@/lib/db";
import { withAudit } from "@/lib/admin/audit";
import { AdminGuardError, countValidAdmins, isValidAdminRow, withAdminLock } from "@/lib/admin/users";
import type { CoderAdminClient } from "@/lib/coder/admin-client";

export class DeleteBlockedError extends Error {
  workspaces: string[];
  constructor(workspaces: string[]) {
    super(`워크스페이스 ${workspaces.length}개가 남아 있어 삭제할 수 없습니다.`);
    this.name = "DeleteBlockedError";
    this.workspaces = workspaces;
  }
}

/**
 * 계정 삭제. profiles·coder_identity 는 on delete cascade 로 함께 사라지지만 Coder 쪽
 * 워크스페이스와 PVC 는 남는다 — 매핑이 사라진 뒤에는 그것이 누구 것인지 되짚을 방법이
 * 없어져 고아 자원이 된다. 그래서 워크스페이스가 하나라도 있으면 거부한다.
 * 정지된 것도 센다: 정지 상태에서도 PVC 는 Longhorn 용량을 계속 점유한다.
 *
 * Coder 사용자는 삭제하지 않고 비활성화한다 — 지우면 빌드 이력이 사라지고, 같은 이메일로
 * 다시 초대할 때 lib/identity.ts 의 409 복구 경로를 쓸 수 없게 된다.
 */
export async function deleteUser(
  actorUserId: string,
  actorEmail: string,
  targetUserId: string,
  coder: CoderAdminClient,
): Promise<void> {
  if (actorUserId === targetUserId) {
    throw new AdminGuardError("self", "자기 자신은 삭제할 수 없습니다.");
  }

  const db = getPool();
  // F9: 감사 기록이 무엇을 지웠는지 스스로 말할 수 있어야 한다 — targetId(uuid)만 남기면
  // 그 uuid 가 가리키던 auth.users 행이 사라진 뒤에는 아무것도 되짚을 수 없다. 이미 하는
  // 조인에 이메일만 더한다.
  const { rows } = await db.query(
    `select p.role, p.status, p.expires_at, u.email as target_email, ci.coder_user_id
     from platform.profiles p
     join auth.users u on u.id = p.user_id
     left join platform.coder_identity ci on ci.user_id = p.user_id
     where p.user_id = $1`,
    [targetUserId],
  );
  if (rows.length === 0) throw new AdminGuardError("not_found", "대상을 찾을 수 없습니다.");
  const { target_email: targetEmail, coder_user_id: coderUserId } = rows[0];

  // updateUser 의 강등 판정과 같은 기준이다("유효한 관리자였는가"). role 만 보면 정지·만료된 admin 을
  // 지우는 것까지 "마지막 관리자" 로 막는다 — 그 사람은 관리자 수에 들어 있지 않다(#13).
  // 여기서의 검사는 빠른 거절용이고(감사 행 없이 막는다), 권위 있는 판정은 아래 잠금 안에서 다시 한다.
  if (isValidAdminRow(rows[0])) {
    const n = await countValidAdmins();
    if (n <= 1) {
      throw new AdminGuardError("last_admin", "마지막 관리자는 삭제할 수 없습니다.");
    }
  }

  if (coderUserId) {
    const mine = (await coder.listAllWorkspaces()).filter((w) => w.owner_id === coderUserId);
    if (mine.length > 0) throw new DeleteBlockedError(mine.map((w) => w.name));
  }

  await withAudit(
    {
      actorUserId,
      action: "delete_user",
      targetType: "user",
      targetId: targetUserId,
      // F9: uuid 하나만 남기면 그 uuid 가 가리키던 행이 사라진 뒤 무엇을 지웠는지 말할 수
      // 없다. actorEmail 도 함께 남긴다 — actor 가 나중에 삭제되면 actor_user_id 는
      // on delete set null 로 비지만 이메일은 남는다.
      detail: { email: targetEmail, coderUserId: coderUserId ?? null, actorEmail },
    },
    // 관리자 수 판정부터 삭제 완료까지를 한 구간으로 직렬화한다 — 두 관리자가 서로를 동시에 지우면
    // 각자 n=2 를 보고 둘 다 통과해 유효한 관리자가 0명이 된다(#12). 잠금은 DB 연결 하나를 쥐지만
    // 관리자 변경끼리만 서로 기다린다.
    () =>
      withAdminLock(async (q) => {
        const { rows: fresh } = await q.query(
          `select role, status, expires_at from platform.profiles where user_id = $1`,
          [targetUserId],
        );
        if (fresh.length === 0) throw new AdminGuardError("not_found", "대상을 찾을 수 없습니다.");
        if (isValidAdminRow(fresh[0]) && (await countValidAdmins(q)) <= 1) {
          throw new AdminGuardError("last_admin", "마지막 관리자는 삭제할 수 없습니다.");
        }
        if (coderUserId) await coder.suspendUser(coderUserId);
        const { error } = await serviceClient().auth.admin.deleteUser(targetUserId);
        if (error) throw error;
      }),
  );
}
