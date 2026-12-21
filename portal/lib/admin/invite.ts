import { getPool } from "@/lib/db";
import { isParseableTimestamp } from "@/lib/admin/profiles";
import { recordAudit, withAudit } from "@/lib/admin/audit";
import { serviceClient, tempPassword } from "@/lib/admin/service-client";

/**
 * 관리자가 계정을 만든다. 이 배포의 SMTP 는 supabase-mail(가짜 발신자)이라 확인 메일이
 * 실제로 나가지 않으므로 email_confirm 을 켜서 확인 단계를 건너뛴다. 대신 임시 비밀번호를
 * 돌려주고, 화면이 그것을 딱 한 번 보여준다.
 *
 * ⚠️ 임시 비밀번호는 서버 로그에도 감사 기록의 detail 에도 남기지 않는다.
 */
export async function inviteUser(
  actorUserId: string,
  actorEmail: string,
  input: { email: string; displayName?: string; expiresAt?: string | null },
): Promise<{ userId: string; tempPassword: string }> {
  // 라우트가 먼저 거르지만 계정 생성 뒤에는 되돌릴 수 없으므로 여기서도 막는다(고아 GoTrue 계정 방지).
  if (input.expiresAt != null && !isParseableTimestamp(input.expiresAt)) {
    throw new Error("expiresAt 을 시각으로 읽을 수 없습니다.");
  }
  const password = tempPassword();

  // F10 (spec §2.5): 계정 생성 전에 먼저 한 줄 남긴다. createUser 다음에만 감사를 쓰면,
  // GoTrue 계정은 생겼는데 그 뒤 단계(프로필 insert 등)가 실패했을 때 그 사실 자체가
  // 어디에도 안 남는다 — GoTrue 계정만 고아로 남고 관리자는 임시 비밀번호를 영영 못 본다.
  // spec 이 이미 "실패는 행을 하나 더" 다행 모델을 택했으니 여기서도 같은 모델을 쓴다.
  await recordAudit({
    actorUserId,
    action: "invite_user_requested",
    targetType: "user",
    targetId: input.email,
    detail: { email: input.email, actorEmail },
  });

  const { data, error } = await serviceClient().auth.admin.createUser({
    email: input.email,
    password,
    email_confirm: true,
  });
  if (error || !data?.user) throw error ?? new Error("계정을 만들지 못했습니다.");
  const userId = data.user.id;

  await withAudit(
    {
      actorUserId,
      action: "invite_user",
      targetType: "user",
      targetId: userId,
      detail: { email: input.email, actorEmail },
    },
    async () => {
      await getPool().query(
        `insert into platform.profiles (user_id, role, status, display_name, expires_at)
         values ($1, 'researcher', 'active', $2, $3)
         on conflict (user_id) do update set display_name = excluded.display_name, expires_at = excluded.expires_at`,
        [userId, input.displayName ?? null, input.expiresAt ?? null],
      );
    },
  );

  return { userId, tempPassword: password };
}
