"use client";
import Link from "next/link";
import { useFormState } from "react-dom";
import { signUp } from "./actions";
import { signInWithGitHub } from "@/app/login/actions";
import { OAuthStartButton } from "@/components/oauth-start-button";
import { Input } from "@/components/ui/input";
import { Field, FieldHint, Label } from "@/components/ui/label";
import { SubmitButton } from "@/components/ui/submit-button";
import { FormError } from "@/components/ui/form-message";
import { AuthCard, OrDivider } from "@/components/auth-card";

export default function SignupPage() {
  const [state, action] = useFormState(signUp, { error: undefined } as { error?: string });
  return (
    <AuthCard title="가입 신청" description="관리자가 승인하면 이 이메일과 비밀번호로 로그인할 수 있습니다.">
      <form action={action} className="flex flex-col gap-4">
        <Field>
          <Label htmlFor="signup-name">이름</Label>
          <Input id="signup-name" name="displayName" autoComplete="name" maxLength={60} placeholder="예: 최원섭" required autoFocus />
        </Field>
        <Field>
          <Label htmlFor="signup-student-id">학번</Label>
          <Input id="signup-student-id" name="studentId" autoComplete="off" spellCheck={false} maxLength={20} placeholder="예: 3315" pattern="[0-9A-Za-z\-]{4,20}" required aria-describedby="signup-student-id-hint" />
          <FieldHint id="signup-student-id-hint">관리자가 승인할 때 본인 확인에 씁니다. 숫자·영문·하이픈 4~20자</FieldHint>
        </Field>
        <Field>
          <Label htmlFor="signup-email">이메일</Label>
          <Input id="signup-email" name="email" type="email" autoComplete="email" inputMode="email" required />
        </Field>
        <Field>
          <Label htmlFor="signup-password">비밀번호</Label>
          <Input id="signup-password" name="password" type="password" autoComplete="new-password" minLength={12} required aria-describedby="signup-password-hint" />
          <FieldHint id="signup-password-hint">12자 이상</FieldHint>
        </Field>
        <Field>
          <Label htmlFor="signup-confirm">비밀번호 확인</Label>
          <Input id="signup-confirm" name="confirm" type="password" autoComplete="new-password" minLength={12} required />
        </Field>
        <FormError>{state?.error}</FormError>
        <SubmitButton className="w-full" pendingText="신청하는 중…">가입 신청</SubmitButton>
      </form>
      <OrDivider />
      {/* GitHub 로 처음 들어온 계정도 같은 승인 대기로 만들어진다(lib/admin/profiles.ts 의 ensureProfile). */}
      <OAuthStartButton action={signInWithGitHub} label="GitHub로 가입 신청" buttonClassName="w-full" />
      <p className="mt-2 text-center text-xs text-muted-foreground">GitHub 로 가입하면 돌아온 뒤 이름과 학번을 입력합니다.</p>
      <p className="mt-6 text-center text-sm text-muted-foreground">
        이미 계정이 있으면 <Link href="/login" className="link-inline">로그인</Link>
      </p>
    </AuthCard>
  );
}
