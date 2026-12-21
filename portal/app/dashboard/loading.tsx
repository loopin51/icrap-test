import { BrandLabel } from "@/components/brand-label";
import { Skeleton } from "@/components/ui/skeleton";
// Next App Router 규약: 서버 컴포넌트인 dashboard/page.tsx 가 Coder API 를 기다리는 동안
// 자동으로 이 화면이 뜬다. 머리글은 PageShell 과 같은 자리·간격에 두고 본문만 스켈레톤으로 채워,
// 로딩이 끝날 때 레이아웃이 튀지 않게 한다(메뉴는 서버 env 를 읽어야 해서 자리만 잡는다).
// ⚠️ 3초 폴링마다는 스피너를 띄우지 않는다 — 목록이 조용히 갱신되는 편이 덜 산만하고,
//    조작 중인 행의 버튼은 이미 비활성이라 진행 중임이 드러난다.
export default function DashboardLoading() {
  return (
    <div className="mx-auto max-w-[1200px] px-4 py-8 sm:px-6 sm:py-12">
      <header className="mb-8 flex flex-wrap items-start justify-between gap-4 border-b border-border pb-6">
        <div>
          <BrandLabel />
          <h1 className="text-2xl font-semibold tracking-[-0.8px] sm:text-3xl">내 자원 현황</h1>
        </div>
        <Skeleton className="h-5 w-72 max-w-full" />
      </header>
      <main id="main" className="rounded-xl border border-border bg-card" aria-busy="true">
        <p className="sr-only" role="status">자원 현황을 불러오는 중</p>
        <div className="grid gap-3 border-b border-border p-4 sm:grid-cols-2 lg:grid-cols-3">
          {[0, 1, 2].map((i) => <Skeleton key={i} className="h-28 rounded-lg" />)}
        </div>
        {[0, 1, 2].map((i) => (
          <div key={i} className="flex items-center gap-6 border-b border-border px-4 py-4 last:border-0">
            <Skeleton className="h-4 w-32" />
            <Skeleton className="h-4 w-28" />
            <Skeleton className="h-4 w-20" />
          </div>
        ))}
      </main>
    </div>
  );
}
