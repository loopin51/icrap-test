import { getPool } from "@/lib/db";
import { withAudit } from "@/lib/admin/audit";
import { validateDisplayName } from "@/lib/signup";

export type DisplayNameResult = { ok: true; changed: boolean; name: string } | { ok: false; error: string };

/**
 * 본인 이름(platform.profiles.display_name)을 바꾼다. Community 모듈이다.
 * 이름은 관리자 사람 목록과 통계 순위(연구원에게는 이름만 보인다)에 그려진다. 그래서 바꿀 때마다 이전 이름과 새 이름을
 * 감사에 **먼저** 남긴다 — 다른 사람 이름으로 바꿔 순위를 꾸미면 누가 언제 그랬는지 관리자가 찾을 수 있게.
 * 대상은 호출자가 넘긴 userId(게이트를 통과한 세션의 본인)뿐이다. 폼에서 대상 id 를 받지 않는다.
 */
export async function changeOwnDisplayName(userId: string, email: string, raw: string): Promise<DisplayNameResult> {
  const name = raw.trim();
  const invalid = validateDisplayName(name);
  if (invalid) return { ok: false, error: invalid };

  const db = getPool();
  const { rows } = await db.query<{ display_name: string | null }>(`select display_name from platform.profiles where user_id = $1`, [userId]);
  if (rows.length === 0) return { ok: false, error: "프로필을 찾지 못했습니다. 다시 로그인한 뒤 시도해 주세요." };
  const before = rows[0].display_name;
  if (before === name) return { ok: true, changed: false, name };

  await withAudit(
    { actorUserId: userId, action: "change_display_name", targetType: "user", targetId: userId, detail: { email, actorEmail: email, from: before, to: name } },
    async () => {
      await db.query(`update platform.profiles set display_name = $2 where user_id = $1`, [userId, name]);
    },
  );
  return { ok: true, changed: true, name };
}
