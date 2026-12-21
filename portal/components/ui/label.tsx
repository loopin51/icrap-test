import * as React from "react";
import { cn } from "@/lib/utils";

// 폼 라벨. DESIGN.md 의 label 서체(Pretendard 14px·500)로 쓴다 — eyebrow(모노·자간 +1.4px)는 한글 라벨에서
// 대체 글꼴로 그려져 "이메 일" 처럼 띄어 보였다(2026-10-09 스크린숏). placeholder 를 라벨 대신 쓰지 않는다 —
// 입력을 시작하면 사라져서 무슨 칸이었는지 알 수 없다(ui-ux-pro-max: Placeholder as only label).
export const Label = React.forwardRef<HTMLLabelElement, React.LabelHTMLAttributes<HTMLLabelElement>>(
  ({ className, ...props }, ref) => (
    <label
      ref={ref}
      className={cn("text-sm font-medium tracking-[-0.1px] text-foreground", className)}
      {...props}
    />
  ),
);
Label.displayName = "Label";

/** 라벨 + 입력 + 도움말을 세로로 묶는다. */
export function Field({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("flex min-w-0 flex-col gap-1.5", className)} {...props} />;
}

export function FieldHint({ className, ...props }: React.HTMLAttributes<HTMLParagraphElement>) {
  return <p className={cn("text-xs text-muted-foreground", className)} {...props} />;
}
