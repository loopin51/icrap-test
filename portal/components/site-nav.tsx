import { Boxes, Layers, Server, ShieldCheck, UserRound } from "lucide-react";
import { LogoutForm } from "@/components/logout-form";
import { MainNav, type NavItem } from "@/components/nav-links";

const icon = "size-5";

export function SiteNav({ isAdmin }: { isAdmin: boolean }) {
  const items: NavItem[] = [
    { href: "/dashboard", label: "내 자원", tab: true, icon: <Boxes aria-hidden className={icon} /> },
    { href: "/jobs", label: "배치 잡", tab: true, icon: <Layers aria-hidden className={icon} /> },
    { href: "/cluster", label: "클러스터 현황", short: "클러스터", tab: true, icon: <Server aria-hidden className={icon} /> },
    { href: "/account", label: "계정", tab: true, icon: <UserRound aria-hidden className={icon} /> },
  ];
  if (isAdmin) items.push({ href: "/admin/people", label: "관리", matchPrefix: "/admin", icon: <ShieldCheck aria-hidden className={icon} /> });
  return <MainNav items={items} trailing={<LogoutForm />} />;
}
