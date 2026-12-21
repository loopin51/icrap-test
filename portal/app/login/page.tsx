"use client";
import Link from "next/link";
import { useFormState } from "react-dom";
import { signIn, signInWithGitHub } from "./actions";
import { OAuthStartButton } from "@/components/oauth-start-button";
import { Input } from "@/components/ui/input";
import { Field, Label } from "@/components/ui/label";
import { SubmitButton } from "@/components/ui/submit-button";
import { FormError, Notice } from "@/components/ui/form-message";
import { AuthCard, OrDivider } from "@/components/auth-card";
import { loginNotice, type LoginSearchParams } from "@/lib/login-notice";

export default function LoginPage({ searchParams }: { searchParams?: LoginSearchParams }) {
  const [state, action] = useFormState(signIn, { error: undefined } as { error?: string });
  const notice = loginNotice(searchParams);
  return (
    <AuthCard title="로그인">
      {notice ? <Notice className="mb-5">{notice}</Notice> : null}
      <form action={action} className="flex flex-col gap-4">
        <Field>
          <Label htmlFor="login-email">이메일</Label>
          <Input id="login-email" name="email" type="email" autoComplete="email" inputMode="email" required autoFocus aria-invalid={state?.error ? true : undefined} />
        </Field>
        <Field>
          <Label htmlFor="login-password">비밀번호</Label>
          <Input id="login-password" name="password" type="password" autoComplete="current-password" required aria-invalid={state?.error ? true : undefined} />
        </Field>
        <FormError>{state?.error}</FormError>
        <SubmitButton className="w-full" pendingText="로그인 중…">로그인</SubmitButton>
      </form>
      <OrDivider />
      <OAuthStartButton action={signInWithGitHub} label="GitHub로 로그인" buttonClassName="w-full" />
      <p className="mt-6 text-center text-sm text-muted-foreground">
        계정이 없으면 <Link href="/signup" className="link-inline">가입 신청</Link>
      </p>
    </AuthCard>
  );
}
