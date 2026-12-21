import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

// 화면 안의 한 덩어리(계정의 비밀번호·로그인 수단·API 토큰 등). DESIGN.md card: surface, hairline, 12px 모서리.
// 제목은 eyebrow(모노·대문자)로 둔다 — h2 라서 화면 읽기 프로그램이 제목 목록으로 건너다닐 수 있다.
export function SectionCard({ title, actions, className, children }: { title: string; actions?: ReactNode; className?: string; children: ReactNode }) {
  return (
    <section className={cn("rounded-xl border border-border bg-card p-4 sm:p-5", className)}>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-mono text-xs uppercase tracking-[1.4px] text-muted-foreground">{title}</h2>
        {actions}
      </div>
      {children}
    </section>
  );
}

/** 카드 없이 제목만 둘 때(표 위 등). */
export function SectionTitle({ children, className }: { children: ReactNode; className?: string }) {
  return <h2 className={cn("mb-3 font-mono text-xs uppercase tracking-[1.4px] text-muted-foreground", className)}>{children}</h2>;
}
