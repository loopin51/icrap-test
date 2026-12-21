import * as React from "react";
import { cn } from "@/lib/utils";

// 조작 결과를 알리는 한 줄. 스크린리더가 바로 읽도록 오류는 role="alert", 성공·안내는 role="status" 로 둔다.
// 색은 상태에만 쓴다(DESIGN.md) — 오류만 destructive, 성공은 잉크 그대로 두고 앞 기호로 구분한다.
export function FormError({ className, children, ...props }: React.HTMLAttributes<HTMLParagraphElement>) {
  if (!children) return null;
  return (
    <p role="alert" className={cn("reveal text-sm text-destructive", className)} {...props}>
      {children}
    </p>
  );
}

export function FormSuccess({ className, children, ...props }: React.HTMLAttributes<HTMLParagraphElement>) {
  if (!children) return null;
  return (
    <p role="status" className={cn("reveal text-sm text-foreground", className)} {...props}>
      <span aria-hidden className="mr-1.5 font-mono">✓</span>
      {children}
    </p>
  );
}

/** 테두리 상자 안내문(정지 안내, 조회 실패 등). tone 이 error 면 role="alert". */
export function Notice({ tone = "info", className, children, ...props }: React.HTMLAttributes<HTMLDivElement> & { tone?: "info" | "error" }) {
  if (!children) return null;
  return (
    <div
      role={tone === "error" ? "alert" : "status"}
      className={cn(
        "reveal rounded-md border p-3 text-sm",
        tone === "error" ? "border-destructive/40 text-destructive" : "border-border bg-card",
        className,
      )}
      {...props}
    >
      {children}
    </div>
  );
}
