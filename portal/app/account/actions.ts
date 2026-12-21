"use server";
import { headers, cookies } from "next/headers";
import { redirect } from "next/navigation";
import { createServerSupabase } from "@/lib/supabase/server";
import { RETURN_TO_ACCOUNT_COOKIE, RETURN_TO_ACCOUNT_VALUE } from "@/lib/oauth-return-cookie";
import { recordAuditQuietly } from "@/lib/admin/audit";
import { requireActiveUser } from "@/lib/admin/guard";
import { changeOwnDisplayName } from "@/lib/account-name";
import { changeOwnStudentId } from "@/lib/account-student-id";
import { revalidatePath } from "next/cache";

const MIN_LENGTH = 12;

export async function changePassword(_prev: unknown, formData: FormData) {
  const password = String(formData.get("password") ?? "");
  const confirm = String(formData.get("confirm") ?? "");
  if (password.length < MIN_LENGTH) return { error: `비밀번호는 ${MIN_LENGTH}자 이상이어야 합니다.` };
  if (password !== confirm) return { error: "두 입력이 일치하지 않습니다." };

  const sb = createServerSupabase();
  const { data, error } = await sb.auth.updateUser({ password });
  if (error) {
    // 원문은 삼키지 않고 서버 로그에만 남긴다 — 사용자에게는 한국어 문구만 보여준다.
    console.error("[account] password change failed:", error.message);
    const { data: { user } } = await sb.auth.getUser();
    if (user) {
      await recordAuditQuietly({
        actorUserId: user.id, action: "change_password_failed", targetType: "user", targetId: user.id,
        detail: { email: user.email, actorEmail: user.email, message: error.message.slice(0, 200) },
      });
    }
    return { error: "비밀번호를 바꾸지 못했습니다. 잠시 후 다시 시도하십시오." };
  }
  if (data.user) {
    await recordAuditQuietly({
      actorUserId: data.user.id, action: "change_password", targetType: "user", targetId: data.user.id,
      detail: { email: data.user.email, actorEmail: data.user.email },
    });
  }
  return { ok: true as const };
}

// 이름 바꾸기. 대상은 세션의 본인뿐이다(폼에서 사용자 id 를 받지 않는다). 정지·만료된 계정은 게이트에서 막힌다.
export async function changeDisplayName(_prev: unknown, formData: FormData): Promise<{ error?: string; ok?: true; name?: string } | null> {
  const gate = await requireActiveUser();
  if (!gate.ok) return { error: "로그인이 필요합니다. 다시 로그인해 주세요." };
  try {
    const r = await changeOwnDisplayName(gate.userId, gate.email, String(formData.get("displayName") ?? ""));
    if (!r.ok) return { error: r.error };
    revalidatePath("/account");
    return { ok: true, name: r.name };
  } catch (e) {
    console.error("[account] display name change failed:", (e as Error).message);
    return { error: "이름을 바꾸지 못했습니다. 잠시 후 다시 시도하십시오." };
  }
}

// 학번 바꾸기. 이름과 같은 방식이다: 대상은 세션의 본인뿐이고 정지·만료된 계정은 게이트에서 막힌다.
export async function changeStudentId(_prev: unknown, formData: FormData): Promise<{ error?: string; ok?: true; studentId?: string } | null> {
  const gate = await requireActiveUser();
  if (!gate.ok) return { error: "로그인이 필요합니다. 다시 로그인해 주세요." };
  try {
    const r = await changeOwnStudentId(gate.userId, gate.email, String(formData.get("studentId") ?? ""));
    if (!r.ok) return { error: r.error };
    revalidatePath("/account");
    return { ok: true, studentId: r.studentId };
  } catch (e) {
    console.error("[account] student id change failed:", (e as Error).message);
    return { error: "학번을 바꾸지 못했습니다. 잠시 후 다시 시도하십시오." };
  }
}

// GoTrue 소스(auth-js GoTrueClient.js)로 확인함: signInWithOAuth() 와 달리 linkIdentity() 는
// URL 을 계산만 해서 돌려주는 게 아니라, 서버(우리 자신)가 직접
// `${url}/user/identities/authorize` 로 fetch 를 보내 GitHub 의 authorize URL 을 JSON 응답으로
// 받아온다. 그 fetch 를 하는 주체가 브라우저가 아니라 이 포털 컨테이너이므로, 여기는
// 브라우저가 닿아야 하는 공개 주소(createOAuthStartSupabase)가 아니라 컨테이너 자신이 닿을 수
// 있는 내부 주소(createServerSupabase, SUPABASE_URL=http://supabase-kong:8000)를 써야 한다.
// 공개 주소(tailnet IP)로 이 fetch 를 보내면 ufw 의 DEFAULT_INPUT_POLICY=DROP 때문에 항상
// 응답으로 받은 data.url 이 GitHub 의 authorize URL 이고, 우리는 그 URL 로 브라우저를
// 리다이렉트만 하면 된다(그 이후에는 브라우저가 직접 GitHub → GoTrue 로 이동한다).
export async function linkGithub() {
  const sb = createServerSupabase();

  const h = headers();
  const host = h.get("host");
  if (!host) redirect("/account?oauth_error=failed");
  const proto = h.get("x-forwarded-proto") ?? "http";

  const { data, error } = await sb.auth.linkIdentity({
    provider: "github",
    options: { redirectTo: `${proto}://${host}/auth/callback` },
  });
  const url = data?.url;
  if (error || !url) {
    console.error("[account] github link start failed:", error?.message);
    redirect("/account?oauth_error=failed");
  }
  // 콜백(/auth/callback)이 /dashboard 가 아니라 /account 로 돌아오게 한다. linkIdentity 호출이
  // 세션 쿠키를 건드릴 수 있어, 이 쿠키는 그 뒤에(리다이렉트 직전에) 심는다.
  cookies().set(RETURN_TO_ACCOUNT_COOKIE, RETURN_TO_ACCOUNT_VALUE, {
    path: "/", maxAge: 600, httpOnly: true, sameSite: "lax",
  });
  redirect(url);
}

// identityId 만 받고 그 값으로 직접 unlinkIdentity 를 부르지 않는다 — supabase-js 의
// unlinkIdentity(identity) 는 UserIdentity 전체를 요구하고(런타임엔 identity_id 만 쓰지만),
// 본인 소유가 아닌 identity_id 를 폼에 조작해 보내는 경우를 여기서 한 번 더 막아 준다
// (GoTrue 쪽도 세션의 사용자로 범위를 좁히므로 이중 방어다).
export async function unlinkGithub(formData: FormData) {
  const identityId = String(formData.get("identityId") ?? "");
  const sb = createServerSupabase();

  const { data, error: listError } = await sb.auth.getUserIdentities();
  if (listError) {
    console.error("[account] failed to read identities before unlink:", listError.message);
    redirect("/account?oauth_error=failed");
  }
  const identity = data?.identities.find((i) => i.identity_id === identityId);
  if (!identity) redirect("/account?oauth_error=failed");

  const { error } = await sb.auth.unlinkIdentity(identity);
  if (error) {
    console.error("[account] github unlink failed:", error.message);
    redirect("/account?oauth_error=failed");
  }
  const { data: { user } } = await sb.auth.getUser();
  if (user) {
    await recordAuditQuietly({
      actorUserId: user.id, action: "github_unlinked", targetType: "user", targetId: user.id,
      detail: { email: user.email, actorEmail: user.email, githubLogin: identity.identity_data?.user_name ?? null },
    });
  }
  redirect("/account");
}
