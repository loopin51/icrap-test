"use client";
import { useFormState } from "react-dom";
import { saveSignupDetails } from "./actions";
import { Input } from "@/components/ui/input";
import { Field, FieldHint, Label } from "@/components/ui/label";
import { SubmitButton } from "@/components/ui/submit-button";
import { FormError } from "@/components/ui/form-message";

export function SignupDetailsForm({ displayName, studentId }: { displayName: string; studentId: string }) {
  const [state, action] = useFormState(saveSignupDetails, { error: undefined } as { error?: string });
  return (
    <form action={action} className="flex flex-col gap-4">
      <Field>
        <Label htmlFor="details-name">이름</Label>
        <Input id="details-name" name="displayName" autoComplete="name" maxLength={60} placeholder="예: 최원섭" defaultValue={displayName} required autoFocus />
      </Field>
      <Field>
        <Label htmlFor="details-student-id">학번</Label>
        <Input id="details-student-id" name="studentId" autoComplete="off" spellCheck={false} maxLength={20} placeholder="예: 3315" pattern="[0-9A-Za-z\-]{4,20}" defaultValue={studentId} required aria-describedby="details-student-id-hint" />
        <FieldHint id="details-student-id-hint">숫자·영문·하이픈 4~20자</FieldHint>
      </Field>
      <FormError>{state?.error}</FormError>
      <SubmitButton className="w-full" pendingText="저장하는 중…">가입 신청 마치기</SubmitButton>
    </form>
  );
}
