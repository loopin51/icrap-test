import { redirect } from "next/navigation";
import { createServerSupabase } from "@/lib/supabase/server";
import { ensureProfile } from "@/lib/admin/profiles";
import { AuthCard } from "@/components/auth-card";
import { SignupDetailsForm } from "./form";

export const dynamic = "force-dynamic";

// GitHub 로 가입한 승인 대기 계정이 이름과 학번을 적는 화면. auth/callback 이 이리로 보낸다.
// 승인 대기가 아니면 쓸 일이 없으므로 대시보드로 돌려보낸다(그쪽 게이트가 상태에 맞게 다시 보낸다).
export default async function SignupDetailsPage() {
  const sb = createServerSupabase();
  const { data: { user } } = await sb.auth.getUser();
  if (!user?.email) redirect("/login");
  const profile = await ensureProfile(user.id, user.email, user.app_metadata?.provider, user.app_metadata);
  if (profile.status !== "pending") redirect("/dashboard");
  return (
    <AuthCard
      title="가입 정보 입력"
      description={<>관리자가 승인할 때 누구인지 확인할 수 있도록 이름과 학번을 적어 주세요. 계정: <span className="font-mono">{user.email}</span></>}
    >
      <SignupDetailsForm displayName={profile.displayName ?? ""} studentId={profile.studentId ?? ""} />
    </AuthCard>
  );
}
