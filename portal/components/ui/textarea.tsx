import * as React from "react";
import { cn } from "@/lib/utils";

// 여러 줄 입력을 Input 과 같은 모양으로 맞춘다(surface 채움, hairline, 1px 잉크 포커스 링). 인자·환경 변수처럼 기계가 읽는 값이라 모노로 둔다.
export const Textarea = React.forwardRef<HTMLTextAreaElement, React.ComponentProps<"textarea">>(
  ({ className, ...props }, ref) => (
    <textarea
      ref={ref}
      className={cn(
        "w-full min-w-0 rounded-md border border-input bg-card px-3 py-2 font-mono text-base transition-colors placeholder:text-muted-foreground/80 hover:border-border-strong focus-visible:border-border-strong focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 aria-[invalid=true]:border-destructive md:text-sm",
        className,
      )}
      {...props}
    />
  ),
);
Textarea.displayName = "Textarea";

/** 체크박스: 16px 로 키워 누르기 쉽게 하고 색은 잉크로 둔다. 라벨 전체를 누를 수 있게 label 로 감싸서 쓴다. */
export const checkboxClass = "size-4 shrink-0 cursor-pointer accent-[hsl(var(--foreground))]";
