import { getPool } from "@/lib/db";
import { withAudit } from "@/lib/admin/audit";
import { serviceClient } from "@/lib/admin/service-client";
import { adminEmails } from "@/lib/env";

/**
 * 이메일·비밀번호 자가 가입. 계정은 승인 대기(pending)로 만들어지고 관리자가 /admin/people
 * 에서 "승인" 해야 쓸 수 있다 — GitHub 자가 가입과 같은 도착점이다.
 *
 * GoTrue 의 공개 /signup 대신 관리 API 로 만든다. 이 배포의 SMTP 는 supabase-mail(가짜
 * 발신자)이라 확인 메일이 나가지 않는다(invite.ts 와 같은 사정). 공개 경로로 가입시키려면
 * GoTrue 의 자동 확인을 켜야 하는데, 그 설정은 형제 프로젝트 access-platform 과 공유하는
 * 인스턴스 전역이다. 이메일 확인 대신 관리자 승인이 "이 사람이 맞는가" 를 판정한다.
 *
 * ⚠️ 관리 API 는 GoTrue 의 가입 레이트 리밋을 거치지 않는다. 그래서 승인 대기 건수에
 * 상한을 둔다 — 공개 도메인에서 누가 계정을 쏟아부어도 쌓이는 양이 여기서 멈춘다.
 */
export const PENDING_LIMIT = 30;
export const MIN_PASSWORD = 12; // /account 의 비밀번호 변경과 같은 기준
const MAX_PASSWORD = 72; // bcrypt 가 72바이트 뒤를 버린다 — GoTrue 도 그 이상은 거부한다
export const MAX_NAME = 60;
// 제어 문자와 글자 방향을 뒤집는 문자(U+202A~202E, U+2066~2069)는 받지 않는다 — 이름은 관리자 승인 화면과 통계 순위에
// 그대로 그려지므로, 방향 문자로 다른 사람 이름처럼 보이게 꾸밀 수 있다.
const NAME_FORBIDDEN = /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/;
// 학번: 학교마다 자릿수가 달라 숫자·영문·하이픈 4~20자로만 막는다(0013 의 CHECK 와 같은 상한).
const STUDENT_ID_RE = /^[0-9A-Za-z-]{4,20}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type SignupResult = { ok: true } | { ok: false; error: string };

const FAILED = "가입 신청을 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.";

/** 이름 하나. 가입(validateIdentity)과 계정 화면의 이름 변경이 같은 기준을 쓴다. 입력은 trim 된 값이어야 한다. */
export function validateDisplayName(name: string): string | null {
  if (!name) return "이름을 입력해 주세요.";
  if (name.length > MAX_NAME) return `이름은 ${MAX_NAME}자 이하여야 합니다.`;
  if (NAME_FORBIDDEN.test(name)) return "이름에 쓸 수 없는 문자가 들어 있습니다.";
  return null;
}

/** 이름과 학번. 이메일 가입과 GitHub 가입(/signup/details)이 같은 기준을 쓴다. 입력은 trim 된 값이어야 한다. */
export function validateIdentity(input: { displayName: string; studentId: string }): string | null {
  if (!input.displayName) return "이름을 입력해 주세요. 관리자가 승인할 때 누구인지 확인하는 데 씁니다.";
  const name = validateDisplayName(input.displayName);
  if (name) return name;
  return validateStudentId(input.studentId);
}

/** 학번 하나. 가입(validateIdentity)과 계정 화면의 학번 변경이 같은 기준을 쓴다. 입력은 trim 된 값이어야 한다. */
export function validateStudentId(studentId: string): string | null {
  if (!studentId) return "학번을 입력해 주세요. 관리자가 승인할 때 본인인지 확인하는 데 씁니다.";
  if (!STUDENT_ID_RE.test(studentId)) return "학번은 숫자·영문·하이픈으로 4~20자여야 합니다.";
  return null;
}

export function validateSignup(input: { email: string; password: string; displayName: string; studentId: string }): string | null {
  if (!EMAIL_RE.test(input.email)) return "이메일 주소를 확인해 주세요.";
  const identity = validateIdentity(input);
  if (identity) return identity;
  if (input.password.length < MIN_PASSWORD) return `비밀번호는 ${MIN_PASSWORD}자 이상이어야 합니다.`;
  if (Buffer.byteLength(input.password, "utf8") > MAX_PASSWORD) return `비밀번호가 너무 깁니다(${MAX_PASSWORD}바이트 이하).`;
  return null;
}

export async function selfSignup(raw: { email: string; password: string; displayName: string; studentId: string }): Promise<SignupResult> {
  const input = {
    email: raw.email.trim().toLowerCase(),
    password: raw.password,
    displayName: raw.displayName.trim(),
    studentId: raw.studentId.trim(),
  };
  const invalid = validateSignup(input);
  if (invalid) return { ok: false, error: invalid };

  // ⚠️ 씨앗 관리자 이메일(PORTAL_ADMIN_EMAILS)은 신청을 받지 않는다. 이 경로는 이메일 소유를 확인하지
  // 않으므로, 아직 계정이 없는 씨앗 이메일을 누가 먼저 신청하면 첫 로그인의 씨앗 승격(ensureProfile)으로
  // 승인 없이 관리자가 된다. 이미 있는 이메일과 같은 응답을 줘서 어느 이메일이 씨앗인지도 드러내지 않는다.
  // 씨앗 이메일 주인은 GitHub 로그인이나 관리자 초대로 들어온다.
  if (adminEmails().includes(input.email)) {
    console.warn("[signup] seed admin email ignored");
    return { ok: true };
  }

  const db = getPool();
  const { rows } = await db.query(`select count(*)::int as n from platform.profiles where status = 'pending'`);
  if ((rows[0]?.n ?? 0) >= PENDING_LIMIT) {
    return { ok: false, error: "승인을 기다리는 가입 신청이 많아 지금은 받을 수 없습니다. 관리자에게 문의해 주세요." };
  }

  const { data, error } = await serviceClient().auth.admin.createUser({
    email: input.email,
    password: input.password,
    email_confirm: true,
    // 소유 증명 없이 만든 계정이라는 표식 — ensureProfile 이 씨앗 승격에서 제외한다(app_metadata 는
    // 관리 API 로만 쓴다). 씨앗 이메일이 가입 뒤에 env 에 추가돼도 이 계정은 승격되지 않는다.
    app_metadata: { self_signup: true },
  });
  if (error || !data?.user) {
    // 이미 있는 이메일도 성공과 같은 응답을 준다 — 이 화면으로 누가 가입돼 있는지 알아낼 수
    // 없게 하기 위해서다(로그인 화면도 "user not found" 를 비밀번호 오류와 같게 보여준다).
    // 기존 계정의 비밀번호는 바뀌지 않는다.
    const code = (error as { code?: string } | null)?.code;
    if (code === "email_exists" || /already been registered/i.test(error?.message ?? "")) {
      console.warn("[signup] duplicate email ignored");
      return { ok: true };
    }
    if (code === "weak_password") return { ok: false, error: "비밀번호가 너무 약합니다. 더 길거나 복잡하게 정해 주세요." };
    console.error("[signup] createUser failed:", error?.message);
    return { ok: false, error: FAILED };
  }
  const userId = data.user.id;

  // status 를 명시한다. 컬럼 기본값도 pending(0003)이지만, 기본값이 바뀌어도 자가 가입이
  // 조용히 active 가 되지 않게 한다. 이 단계가 실패해도 계정은 고아로 남지 않는다 —
  // 첫 로그인 때 ensureProfile 이 기본값(pending)으로 행을 만든다. 이름·학번만 잃는다.
  try {
    await withAudit(
      {
        actorUserId: userId,
        action: "self_signup_pending",
        targetType: "user",
        targetId: userId,
        detail: { email: input.email, actorEmail: input.email, provider: "email", name: input.displayName, studentId: input.studentId },
      },
      async () => {
        await db.query(
          `insert into platform.profiles (user_id, role, status, display_name, student_id)
           values ($1, 'researcher', 'pending', $2, $3)
           on conflict (user_id) do nothing`,
          [userId, input.displayName, input.studentId],
        );
      },
    );
  } catch (e) {
    console.error("[signup] profile insert failed:", (e as Error).message);
  }
  return { ok: true };
}

/**
 * GitHub 로 가입한 승인 대기 계정이 이름과 학번을 적는다(/signup/details). GitHub 는 둘 다 주지 않는다.
 * 승인 대기(pending)일 때만 쓴다 — 승인된 뒤에 학번을 바꾸면 관리자가 확인한 사람과 달라질 수 있다.
 * 바뀐 행이 없으면(이미 승인·정지됨, 행 없음) 오류를 돌려준다.
 */
export async function submitSignupDetails(
  user: { id: string; email: string },
  raw: { displayName: string; studentId: string },
): Promise<SignupResult> {
  const input = { displayName: raw.displayName.trim(), studentId: raw.studentId.trim() };
  const invalid = validateIdentity(input);
  if (invalid) return { ok: false, error: invalid };
  let updated = 0;
  await withAudit(
    {
      actorUserId: user.id,
      action: "signup_details_submitted",
      targetType: "user",
      targetId: user.id,
      detail: { email: user.email, actorEmail: user.email, name: input.displayName, studentId: input.studentId },
    },
    async () => {
      const res = await getPool().query(
        `update platform.profiles set display_name = $2, student_id = $3
         where user_id = $1 and status = 'pending'`,
        [user.id, input.displayName, input.studentId],
      );
      updated = res.rowCount ?? 0;
    },
  );
  if (updated === 0) return { ok: false, error: "승인 대기 중인 가입 신청이 아니어서 저장하지 않았습니다." };
  return { ok: true };
}

/** GitHub 가입 직후 이름·학번 입력 화면으로 보내야 하는가. 이메일 가입은 신청 폼에서 이미 받았다. */
export function needsSignupDetails(profile: { status: string; displayName: string | null; studentId?: string | null }): boolean {
  return profile.status === "pending" && (!profile.displayName || !profile.studentId);
}
