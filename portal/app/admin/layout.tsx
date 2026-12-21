import { requireAdminPage } from "@/lib/admin/guard";
import { PageShell } from "@/components/page-shell";
import { NavLinks, type NavItem } from "@/components/nav-links";

export const dynamic = "force-dynamic";

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  // 화면 껍데기용 게이트. 데이터를 지키는 것은 각 page 가 스스로 부르는 같은 함수다
  // (layout 은 클라이언트 이동에서 다시 렌더되지 않는다 — requireAdminPage 주석 참고).
  await requireAdminPage();

  // F15: 탭도 nav 성격 링크다 — .link-nav 로 통일한다(전체 채움은 featured 제목용).
  // 내 자원/계정/클러스터/로그아웃은 주 메뉴가 이미 담당하므로, 여기 남는 것은 관리 화면 내부 탭뿐이다.
  const tabs: NavItem[] = [
    { href: "/admin/people", label: "사람" },
    { href: "/admin/jobs", label: "잡" },
    { href: "/admin/jobs", label: "잡" },
    { href: "/admin/teams", label: "팀" },
    { href: "/admin/audit", label: "기록" },
  ];

  return (
    <PageShell title="관리" section="ADMIN" isAdmin={true}>
      <NavLinks label="관리 화면" items={tabs} className="mb-6 border-b border-border pb-3 font-mono text-xs uppercase tracking-[1.4px]" />
      {children}
    </PageShell>
  );
}
