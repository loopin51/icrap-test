import { getPool } from "@/lib/db";
import { withAudit } from "@/lib/admin/audit";
import { RECLAIM_DAY_CHOICES, RECLAIM_REASON_MAX, type ReclaimNotice } from "@/lib/admin/reclaim-shared";

export type { ReclaimNotice } from "@/lib/admin/reclaim-shared";

export class ReclaimInputError extends Error {}

// 라우트 입력 검증. 기한은 고정 선택지의 날수로만 받는다(reclaim-shared 참고).
export function parseReclaimInput(body: unknown, now: number = Date.now()): { deadline: Date; reason: string } {
  const b = (body ?? {}) as { days?: unknown; reason?: unknown };
  if (typeof b.days !== "number" || !(RECLAIM_DAY_CHOICES as readonly number[]).includes(b.days)) {
    throw new ReclaimInputError(`기한은 ${RECLAIM_DAY_CHOICES.join("·")}일 중 하나여야 합니다.`);
  }
  const reason = typeof b.reason === "string" ? b.reason.trim() : "";
  if (reason.length === 0) throw new ReclaimInputError("사유를 적어야 합니다 — 연구원에게 그대로 보입니다.");
  if (reason.length > RECLAIM_REASON_MAX) throw new ReclaimInputError(`사유는 ${RECLAIM_REASON_MAX}자 이하여야 합니다.`);
  return { deadline: new Date(now + b.days * 86_400_000), reason };
}

interface Row { workspace_id: string; deadline: Date | string; reason: string; scheduled_at: Date | string; scheduled_by_email: string }

function toNotice(r: Row): ReclaimNotice {
  const iso = (v: Date | string) => (v instanceof Date ? v.toISOString() : new Date(v).toISOString());
  return { deadline: iso(r.deadline), reason: r.reason, scheduledAt: iso(r.scheduled_at), scheduledByEmail: r.scheduled_by_email };
}

export async function listReclaims(workspaceIds: string[]): Promise<Map<string, ReclaimNotice>> {
  const out = new Map<string, ReclaimNotice>();
  if (workspaceIds.length === 0) return out;
  const { rows } = await getPool().query(
    `select workspace_id, deadline, reason, scheduled_at, scheduled_by_email
       from platform.workspace_reclaim where workspace_id = any($1::uuid[])`,
    [workspaceIds],
  );
  for (const r of rows as Row[]) out.set(String(r.workspace_id), toNotice(r));
  return out;
}

// 목록에 예고를 붙인다. DB 를 못 읽으면 예고 없이 돌려주고 degraded 로 알린다 — 목록·정지·삭제는 살아야 한다.
export async function attachReclaims<T extends { id: string }>(items: T[]): Promise<{ items: (T & { reclaim: ReclaimNotice | null })[]; ok: boolean }> {
  try {
    const map = await listReclaims(items.map((i) => i.id));
    return { items: items.map((i) => ({ ...i, reclaim: map.get(i.id) ?? null })), ok: true };
  } catch (e) {
    console.error("[reclaim] 예고를 읽지 못했습니다:", (e as Error).message);
    return { items: items.map((i) => ({ ...i, reclaim: null })), ok: false };
  }
}

export interface ReclaimTarget { id: string; name: string; ownerName: string }

// 감사 기록을 먼저 쓴다(withAudit). 이미 예고가 있으면 기한·사유를 새 값으로 바꾼다 — 기한 연장이 곧 재예고다.
export async function scheduleReclaim(actorUserId: string, actorEmail: string, target: ReclaimTarget, deadline: Date, reason: string): Promise<ReclaimNotice> {
  return withAudit(
    {
      actorUserId, action: "reclaim_scheduled", targetType: "workspace", targetId: target.id,
      detail: { name: target.name, owner: target.ownerName, deadline: deadline.toISOString(), reason, actorEmail },
    },
    async () => {
      const { rows } = await getPool().query(
        `insert into platform.workspace_reclaim
           (workspace_id, workspace_name, owner_name, deadline, reason, scheduled_by, scheduled_by_email)
         values ($1, $2, $3, $4, $5, $6, $7)
         on conflict (workspace_id) do update set
           workspace_name = excluded.workspace_name, owner_name = excluded.owner_name, deadline = excluded.deadline,
           reason = excluded.reason, scheduled_by = excluded.scheduled_by,
           scheduled_by_email = excluded.scheduled_by_email, scheduled_at = now()
         returning workspace_id, deadline, reason, scheduled_at, scheduled_by_email`,
        [target.id, target.name, target.ownerName, deadline.toISOString(), reason, actorUserId, actorEmail],
      );
      return toNotice(rows[0] as Row);
    },
  );
}

// 예고가 없으면 null 이고 감사를 쓰지 않는다(취소할 것이 없었다). 이름은 예고 행에서 읽는다 —
// 워크스페이스가 이미 Coder 에서 사라졌어도 기록에 무엇을 취소했는지가 남아야 한다.
// 취소한 예고의 이름·주인·기한을 돌려준다(라우트가 취소 사건을 발행할 때 쓴다).
export interface CancelledReclaim { workspaceName: string; ownerName: string; deadline: string }
export async function cancelReclaim(actorUserId: string, actorEmail: string, workspaceId: string): Promise<CancelledReclaim | null> {
  const { rows } = await getPool().query(
    `select workspace_name, owner_name, deadline from platform.workspace_reclaim where workspace_id = $1`, [workspaceId],
  );
  const row = rows[0] as { workspace_name: string; owner_name: string; deadline: Date | string } | undefined;
  if (!row) return null;
  // 삭제 전에 계산한다 — withAudit 안에서 삭제 뒤에 던지면 이미 끝난 취소가 실패(_failed)로 기록된다.
  const deadline = row.deadline instanceof Date ? row.deadline.toISOString() : new Date(row.deadline).toISOString();
  return withAudit(
    { actorUserId, action: "reclaim_cancelled", targetType: "workspace", targetId: workspaceId, detail: { name: row.workspace_name, owner: row.owner_name, actorEmail } },
    async () => {
      const { rowCount } = await getPool().query(`delete from platform.workspace_reclaim where workspace_id = $1`, [workspaceId]);
      if ((rowCount ?? 0) === 0) return null; // 그사이 다른 요청이 지웠다
      return { workspaceName: row.workspace_name, ownerName: row.owner_name, deadline };
    },
  );
}

// 워크스페이스를 실제로 지운 뒤 부른다. 삭제 자체가 delete_workspace 로 기록되므로 여기서는 감사를 쓰지 않는다.
export async function clearReclaim(workspaceId: string): Promise<void> {
  await getPool().query(`delete from platform.workspace_reclaim where workspace_id = $1`, [workspaceId]);
}
