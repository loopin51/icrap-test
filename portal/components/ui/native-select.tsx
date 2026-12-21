import * as React from "react";
import { cn } from "@/lib/utils";

// 브라우저 기본 select 를 Input 과 같은 모양으로 맞춘다(surface 채움, hairline 테두리, 1px 잉크 포커스 링).
// Radix Select 를 들이지 않는 이유: 표 안의 작은 선택에 키보드·모바일 기본 동작이 이미 충분하고 의존성이 늘어난다.
// size="sm" 은 표 안 행 높이에 맞춘 32px 이다.
export const NativeSelect = React.forwardRef<
  HTMLSelectElement,
  React.SelectHTMLAttributes<HTMLSelectElement> & { inputSize?: "default" | "sm" }
>(({ className, inputSize = "default", ...props }, ref) => (
  <select
    ref={ref}
    className={cn(
      "rounded-md border border-input bg-card px-2 transition-colors hover:border-border-strong focus-visible:border-border-strong focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50",
      inputSize === "sm" ? "h-8 font-mono text-xs" : "h-10 text-base md:text-sm",
      className,
    )}
    {...props}
  />
));
NativeSelect.displayName = "NativeSelect";
