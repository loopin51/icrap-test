"use client";
import { useFormStatus } from "react-dom";
import { Button, type ButtonProps } from "@/components/ui/button";

// 서버 액션 폼의 제출 버튼. 보내는 동안 비활성으로 두고 문구를 바꿔, 두 번 누르는 것을 막고 진행 중임을 알린다.
export function SubmitButton({ children, pendingText, disabled, ...props }: ButtonProps & { pendingText?: string }) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" {...props} disabled={pending || disabled} aria-busy={pending}>
      {pending ? (pendingText ?? "처리 중…") : children}
    </Button>
  );
}
