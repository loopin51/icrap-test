import type { ReactNode } from "react";
import { BrandLabel } from "@/components/brand-label";
import { SiteNav } from "@/components/site-nav";
import { cn } from "@/lib/utils";

// 로그인 뒤 모든 화면의 머리글(브랜드·제목·주 메뉴)과 본문 폭. 화면마다 같은 마크업을 복사하던 것을 한 곳에 모았다 —
// 머리글 높이·간격이 화면마다 어긋나지 않게 하고, 본문으로 건너뛰기 링크가 가리킬 #main 을 늘 같은 자리에 둔다.
// width 는 본문(main)에만 건다. 머리글까지 좁히면 주 메뉴(8~10개 + 로그아웃)가 들어가지 못해 /account(560px)에서
// 두 줄로 접히고 로그아웃 버튼이 따로 떠 있었다 — 머리글은 모든 화면에서 1200px 틀을 써서 같은 자리에 둔다.
const WIDTH = { wide: "max-w-[1200px]", medium: "max-w-[1000px]", narrow: "max-w-[760px]", form: "max-w-[560px]" } as const;

export function PageShell({ title, section, isAdmin, width = "wide", children }: {
  title: string;
  section?: string;
  isAdmin: boolean;
  width?: keyof typeof WIDTH;
  children: ReactNode;
}) {
  return (
    // 좁은 화면은 주 메뉴가 아래 탭 막대(고정, 56px + 안전 영역)로 가므로 본문 아래에 그만큼 비운다. 머리글도 메뉴 버튼이 빠져 낮아진다.
    <div className="mx-auto max-w-[1200px] px-4 pb-[calc(5.5rem+env(safe-area-inset-bottom))] pt-6 sm:px-6 sm:py-12">
      <header className="mb-5 flex flex-wrap items-start justify-between gap-4 border-b border-border pb-4 sm:mb-8 sm:pb-6">
        <div className="min-w-0">
          <BrandLabel section={section} />
          <h1 className="text-2xl font-semibold tracking-[-0.8px] sm:text-3xl">{title}</h1>
        </div>
        <SiteNav isAdmin={isAdmin} />
      </header>
      <main id="main" tabIndex={-1} className={cn("enter-stagger focus:outline-none", WIDTH[width])}>
        {children}
      </main>
    </div>
  );
}
