import { getPool } from "@/lib/db";
import { recordAudit, withAudit } from "@/lib/admin/audit";
import { serviceClient, tempPassword } from "@/lib/admin/service-client";
import { AdminGuardError } from "@/lib/admin/users";

/**
 * 관리자가 다른 사용자의 비밀번호를 새 임시값으로 재설정한다.
 *
 * 왜 필요한가: 이 배포의 SMTP 는 가짜 발신자라 재설정 메일이 나가지 않는다. 초대 때 한 번
 * 보여준 임시 비밀번호가 유일한 기회였고, 그것을 잃으면 복구할 길이 없었다.
 *
 * ⚠️ 새 비밀번호는 반환값에만 실린다 — 서버 로그에도 감사 기록의 detail 에도 남기지 않는다.
 * ⚠️ 자기 자신은 대상이 될 수 없다. 본인은 /account 로 바꾸며, 이 경로로 바꾸면 화면에
 *    자기 비밀번호가 평문으로 뜬다.
 *
 * 마지막 관리자 가드는 걸지 않는다 — 비밀번호를 바꿔도 role 은 그대로라 유효한 관리자 수가
 * 줄지 않는다.
 */
export async function resetPassword(
  actorUserId: string,
  actorEmail: string,
  targetUserId: string,
): Promise<{ tempPassword: string }> {
  if (actorUserId === targetUserId) {
    throw new AdminGuardError("self", "자기 비밀번호는 계정 화면에서 바꾸십시오.");
  }

  // 대상이 실재하는지 먼저 본다. 이메일은 감사 기록에 남길 식별자이기도 하다 —
  // uuid 만 남기면 나중에 누구였는지 되짚기 어렵다.
  const { rows } = await getPool().query(
    `select u.email
     from auth.users u
     join platform.profiles p on p.user_id = u.id
     where u.id = $1`,
    [targetUserId],
  );
  if (rows.length === 0) throw new AdminGuardError("not_found", "대상을 찾을 수 없습니다.");
  const email = rows[0].email as string;

  const password = tempPassword();

  // spec §2.5 의 다행 모델: 바꾸기 전에 한 줄 남긴다. 성공 후에만 쓰면, GoTrue 는 바뀌었는데
  // 그 뒤가 실패했을 때 "누가 이 사람의 비밀번호를 무효화했는가" 가 어디에도 안 남는다.
  await recordAudit({
    actorUserId,
    action: "reset_password_requested",
    targetType: "user",
    targetId: targetUserId,
    detail: { email, actorEmail },
  });

  await withAudit(
    {
      actorUserId,
      action: "reset_password",
      targetType: "user",
      targetId: targetUserId,
      detail: { email, actorEmail },
    },
    async () => {
      const { error } = await serviceClient().auth.admin.updateUserById(targetUserId, { password });
      if (error) throw error;
    },
  );

  return { tempPassword: password };
}
