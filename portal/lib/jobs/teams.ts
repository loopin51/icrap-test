import { getPool } from "@/lib/db";
import { withAudit } from "@/lib/admin/audit";

export async function getTeam(userId: string): Promise<string | null> {
  const { rows } = await getPool().query(`select team from platform.team_membership where user_id = $1`, [userId]);
  return (rows[0]?.team as string | undefined) ?? null;
}

/**
 * 팀 이름이 실제로 존재하는지는 여기서 보지 않는다 — 원천이 k8s 라 라우트가
 * listTeamNamespaces 로 먼저 대조한다. 이 함수는 DB 만 안다.
 * actorEmail 을 남기는 이유: audit_log.actor_user_id 는 on delete set null 이다.
 */
export async function assignTeam(actorUserId: string, actorEmail: string, targetUserId: string, team: string | null): Promise<void> {
  const db = getPool();
  await withAudit(
    { actorUserId, action: "assign_team", targetType: "user", targetId: targetUserId, detail: { team, actorEmail } },
    async () => {
      if (team === null) {
        await db.query(`delete from platform.team_membership where user_id = $1`, [targetUserId]);
        return;
      }
      await db.query(
        `insert into platform.team_membership (user_id, team, assigned_by) values ($1, $2, $3)
         on conflict (user_id) do update set team = excluded.team, assigned_by = excluded.assigned_by, assigned_at = now()`,
        [targetUserId, team, actorUserId],
      );
    },
  );
}
