"use server";
import { redirect } from "next/navigation";
import { createServerSupabase } from "@/lib/supabase/server";
import { submitSignupDetails } from "@/lib/signup";

const FAILED = "저장하지 못했습니다. 잠시 후 다시 시도해 주세요.";

export async function saveSignupDetails(_prev: unknown, formData: FormData) {
  const sb = createServerSupabase();
  const { data: { user } } = await sb.auth.getUser();
  if (!user?.email) redirect("/login");

  let result;
  try {
    result = await submitSignupDetails(
      { id: user.id, email: user.email },
      { displayName: String(formData.get("displayName") ?? ""), studentId: String(formData.get("studentId") ?? "") },
    );
  } catch (e) {
    console.error("[signup/details] failed:", (e as Error).message);
    return { error: FAILED };
  }
  if (!result.ok) return { error: result.error };
  // 이메일 가입과 같은 도착점이다 — 승인 대기 계정은 어떤 화면에도 들어갈 수 없으므로 세션을 남기지 않는다.
  await sb.auth.signOut();
  redirect("/login?reason=pending");
}
