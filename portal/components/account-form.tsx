"use client";
import { useFormState } from "react-dom";
import { changeDisplayName, changePassword, changeStudentId } from "@/app/account/actions";
import { Input } from "@/components/ui/input";
import { Field, FieldHint, Label } from "@/components/ui/label";
import { SubmitButton } from "@/components/ui/submit-button";
import { FormError, FormSuccess } from "@/components/ui/form-message";
import { SectionCard } from "@/components/section-card";

export function AccountForm() {
  const [state, action] = useFormState(changePassword, null as { error?: string; ok?: true } | null);
  return (
    <SectionCard title="비밀번호 변경">
      <form action={action} className="flex flex-col gap-4">
        <Field>
          <Label htmlFor="new-password">새 비밀번호</Label>
          <Input id="new-password" type="password" name="password" autoComplete="new-password" minLength={12} required aria-describedby="new-password-hint" aria-invalid={state?.error ? true : undefined} />
          <FieldHint id="new-password-hint">12자 이상</FieldHint>
        </Field>
        <Field>
          <Label htmlFor="confirm-password">새 비밀번호 확인</Label>
          <Input id="confirm-password" type="password" name="confirm" autoComplete="new-password" minLength={12} required aria-invalid={state?.error ? true : undefined} />
        </Field>
        <FormError>{state?.error}</FormError>
        <FormSuccess>{state?.ok ? "비밀번호를 바꿨습니다." : null}</FormSuccess>
        <div><SubmitButton pendingText="바꾸는 중…">비밀번호 바꾸기</SubmitButton></div>
      </form>
    </SectionCard>
  );
}

export function DisplayNameForm({ current }: { current: string | null }) {
  const [state, action] = useFormState(changeDisplayName, null as { error?: string; ok?: true; name?: string } | null);
  return (
    <SectionCard title="표시 이름">
      <form action={action} className="flex flex-col gap-4">
        <Field>
          <Label htmlFor="display-name">이름</Label>
          <Input
            id="display-name"
            name="displayName"
            autoComplete="name"
            maxLength={60}
            required
            defaultValue={current ?? ""}
            placeholder={current ? undefined : "예: 홍길동"}
            aria-describedby="display-name-hint"
            aria-invalid={state?.error ? true : undefined}
          />
          <FieldHint id="display-name-hint">
            관리자 화면에 이 이름이 보입니다. 60자 이하.
          </FieldHint>
        </Field>
        <FormError>{state?.error}</FormError>
        <FormSuccess>{state?.ok ? `이름을 저장했습니다: ${state.name}` : null}</FormSuccess>
        <div><SubmitButton pendingText="저장하는 중…">이름 저장</SubmitButton></div>
      </form>
    </SectionCard>
  );
}

// 학번은 관리자 사람 목록에 보이고 가입 승인 때 본인 확인에 쓰였다. 형식은 lib/signup.ts 의 STUDENT_ID_RE 와 같다(숫자·영문·하이픈 4~20자, 클라이언트에서 그 모듈을 import 하지 않는다).
export function StudentIdForm({ current }: { current: string | null }) {
  const [state, action] = useFormState(changeStudentId, null as { error?: string; ok?: true; studentId?: string } | null);
  return (
    <SectionCard title="학번">
      <form action={action} className="flex flex-col gap-4">
        <Field>
          <Label htmlFor="student-id">학번</Label>
          <Input
            id="student-id"
            name="studentId"
            autoComplete="off"
            minLength={4}
            maxLength={20}
            pattern="[0-9A-Za-z\-]{4,20}"
            required
            defaultValue={current ?? ""}
            placeholder={current ? undefined : "예: 3315"}
            aria-describedby="student-id-hint"
            aria-invalid={state?.error ? true : undefined}
          />
          <FieldHint id="student-id-hint">
            {current
              ? "관리자 화면에 이 학번이 보입니다. 숫자·영문·하이픈으로 4~20자."
              : "아직 학번이 없습니다. 관리자 화면에 보이며, 숫자·영문·하이픈으로 4~20자입니다."}
          </FieldHint>
        </Field>
        <FormError>{state?.error}</FormError>
        <FormSuccess>{state?.ok ? `학번을 저장했습니다: ${state.studentId}` : null}</FormSuccess>
        <div><SubmitButton pendingText="저장하는 중…">학번 저장</SubmitButton></div>
      </form>
    </SectionCard>
  );
}
