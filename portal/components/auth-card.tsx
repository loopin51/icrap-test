import type { ReactNode } from "react";
import { BrandLabel } from "@/components/brand-label";
import { Card } from "@/components/ui/card";

// 로그인·가입 신청 화면의 공통 틀. 좁은 화면에서도 카드가 화면 가장자리에 붙지 않게 16px 여백을 둔다.
export function AuthCard({ title, description, children }: { title: string; description?: ReactNode; children: ReactNode }) {
  return (
    <main id="main" className="mx-auto flex min-h-screen max-w-md items-center px-4 py-10 sm:px-6">
      <Card className="w-full p-6 sm:p-8">
        <BrandLabel />
        <h1 className="text-2xl font-semibold tracking-[-0.8px]">{title}</h1>
        {description ? <p className="mt-2 text-sm text-muted-foreground">{description}</p> : null}
        <div className="mt-6">{children}</div>
      </Card>
    </main>
  );
}

export function OrDivider() {
  return (
    <div className="my-5 flex items-center gap-3 font-mono text-xs uppercase tracking-[1.4px] text-muted-foreground" role="separator">
      <span className="h-px flex-1 bg-border" />
      또는
      <span className="h-px flex-1 bg-border" />
    </div>
  );
}
