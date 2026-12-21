import { getPool } from "@/lib/db";
import { withAudit } from "@/lib/admin/audit";
import { validateStudentId } from "@/lib/signup";

export type StudentIdResult = { ok: true; changed: boolean; studentId: string } | { ok: false; error: string };

/**
 * 본인 학번(platform.profiles.student_id)을 바꾼다. Community 모듈이다.
 * 학번은 관리자가 가입을 승인할 때 본인을 확인하는 데 쓰고 사람 목록에도 그려진다. 그래서 바꿀 때마다 이전 학번과 새 학번을
 * 감사에 **먼저** 남긴다(lib/account-name.ts 와 같은 방식). 대상은 호출자가 넘긴 userId(게이트를 통과한 세션의 본인)뿐이다.
 */
export async function changeOwnStudentId(userId: string, email: string, raw: string): Promise<StudentIdResult> {
  const studentId = raw.trim();
  const invalid = validateStudentId(studentId);
  if (invalid) return { ok: false, error: invalid };

  const db = getPool();
  const { rows } = await db.query<{ student_id: string | null }>(`select student_id from platform.profiles where user_id = $1`, [userId]);
  if (rows.length === 0) return { ok: false, error: "프로필을 찾지 못했습니다. 다시 로그인한 뒤 시도해 주세요." };
  const before = rows[0].student_id;
  if (before === studentId) return { ok: true, changed: false, studentId };

  await withAudit(
    { actorUserId: userId, action: "change_student_id", targetType: "user", targetId: userId, detail: { email, actorEmail: email, from: before, to: studentId } },
    async () => {
      await db.query(`update platform.profiles set student_id = $2 where user_id = $1`, [userId, studentId]);
    },
  );
  return { ok: true, changed: true, studentId };
}
