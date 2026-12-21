import { redirect } from "next/navigation";
import { requireActiveUser, loginRedirectFor } from "@/lib/admin/guard";
import { createServerSupabase } from "@/lib/supabase/server";
import { AccountForm, DisplayNameForm, StudentIdForm } from "@/components/account-form";
import { IdentityList } from "@/components/identity-list";
import { oauthErrorMessage } from "@/lib/auth-errors";
import { PageShell } from "@/components/page-shell";
import { Notice } from "@/components/ui/form-message";

export const dynamic = "force-dynamic";

export default async function AccountPage({ searchParams }: { searchParams?: { oauth_error?: string } }) {
  const gate = await requireActiveUser();
  if (!gate.ok) redirect(loginRedirectFor(gate));

  // requireActiveUser() 도 내부적으로 세션을 읽지만 identities 는 돌려주지 않는다 — 이 화면만
  // 쓰는 값이라 여기서 따로 읽는다(dashboard 가 userCoder() 를 게이트와 별도로 부르는 것과 같은 결).
  // error 를 버리지 않는다: 조회 실패를 identities=[] 로 뭉개면 이미 GitHub 를 연동한 사용자에게도
  // "GitHub 연동" 버튼이 다시 뜨는 오동작이 생긴다(null=측정 불가 vs 0=없음을 구분하는 이 리포의
  // 관례, lib/cluster·lib/admin 참고).
  const { data: identitiesData, error: identitiesError } = await createServerSupabase().auth.getUserIdentities();
  if (identitiesError) {
    console.error("[account] failed to read identities:", identitiesError.message);
  }
  const identities = identitiesData?.identities ?? [];
  const notice = oauthErrorMessage(searchParams?.oauth_error);

  return (
    <PageShell title="계정" isAdmin={gate.profile.role === "admin"} width="form">
      {/* F17: 초대받은 사람이 반드시 거치는 유일한 화면이 막다른 길이면 안 된다 — PageShell 의 주 메뉴가 그 출구다. */}
      <p className="mb-6 font-mono text-xs text-muted-foreground">로그인 계정 <span className="text-foreground">{gate.email}</span></p>
      {notice ? <Notice className="mb-4">{notice}</Notice> : null}
      <div className="flex flex-col gap-6">
        <DisplayNameForm current={gate.profile.displayName} />
        <StudentIdForm current={gate.profile.studentId ?? null} />
        <AccountForm />
        {identitiesError ? (
          <Notice tone="error">연동된 로그인 수단을 불러오지 못했습니다. 잠시 후 다시 시도하십시오.</Notice>
        ) : (
          <IdentityList identities={identities} />
        )}
      </div>
    </PageShell>
  );
}
