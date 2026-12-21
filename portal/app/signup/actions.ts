"use server";
import { redirect } from "next/navigation";
import { selfSignup } from "@/lib/signup";

export async function signUp(_prev: unknown, formData: FormData) {
  const email = String(formData.get("email") ?? "");
  const password = String(formData.get("password") ?? "");
  const confirm = String(formData.get("confirm") ?? "");
  const displayName = String(formData.get("displayName") ?? "");
  const studentId = String(formData.get("studentId") ?? "");
  if (password !== confirm) return { error: "비밀번호 확인이 일치하지 않습니다." };

  let result;
  try {
    result = await selfSignup({ email, password, displayName, studentId });
  } catch (e) {
    console.error("[signup] failed:", (e as Error).message);
    return { error: "가입 신청을 처리하지 못했습니다. 잠시 후 다시 시도해 주세요." };
  }
  if (!result.ok) return { error: result.error };
  // 로그인시키지 않는다 — 승인 대기 계정은 어차피 어떤 화면에도 들어갈 수 없다.
  redirect("/login?reason=signup_requested");
}
