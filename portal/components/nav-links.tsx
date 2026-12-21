"use client";
// 현재 페이지 표시(aria-current)와 좁은 화면의 아래 탭 막대·더보기 시트. 어떤 링크를 보일지는 서버(SiteNav·관리 레이아웃)가 정한다 —
// 기능 등급(env)은 서버에서만 읽을 수 있기 때문이다. 여기서는 경로만 본다.
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Menu, X } from "lucide-react";

export interface NavItem {
  href: string;
  label: string;
  /** 이 접두사로 시작하는 경로에서도 현재 페이지로 본다(예: 관리 → /admin). */
  matchPrefix?: string;
  /** 라벨 뒤에 붙는 부가 표시(읽지 않은 알림 수 등). */
  extra?: ReactNode;
  /** 좁은 화면의 아래 탭 막대에 둔다. 나머지는 더보기 시트로 간다. */
  tab?: boolean;
  /** 탭 막대의 짧은 이름(칸이 72px 남짓이다). 없으면 label. */
  short?: string;
  /** 좁은 화면의 탭·시트에 쓰는 아이콘(aria-hidden). 넓은 화면은 글자만 쓴다. */
  icon?: ReactNode;
  /** 탭 아이콘 모서리에 붙는 부가 표시. extra 의 탭 막대판이다. */
  tabExtra?: ReactNode;
}

function isCurrent(pathname: string, item: NavItem): boolean {
  if (pathname === item.href) return true;
  const prefix = item.matchPrefix ?? item.href;
  return pathname.startsWith(prefix + "/");
}

/** 관리 화면 안의 탭처럼 접지 않는 가로 링크 줄. */
export function NavLinks({ items, className, label }: { items: NavItem[]; className?: string; label: string }) {
  const pathname = usePathname() ?? "";
  return (
    <nav aria-label={label} className={className}>
      <ul className="flex flex-wrap gap-x-5 gap-y-2">
        {items.map((item) => (
          <li key={item.href} className="whitespace-nowrap">
            <Link href={item.href} className="link-nav inline-flex py-1" aria-current={isCurrent(pathname, item) ? "page" : undefined}>
              {item.label}
              {item.extra}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** 주 메뉴. 640px 이상은 머리글 오른쪽의 가로 한 줄이다.
 *  그보다 좁으면 엄지가 닿는 화면 아래에 탭 막대(tab 이 붙은 항목 + 더보기)를 고정하고, 나머지 항목과 trailing(로그아웃)은
 *  더보기가 아래에서 올리는 시트에 담는다. 예전 접는 메뉴는 오른쪽 위 버튼 하나에 열 개를 몰아 넣어 한 손으로 닿지 않았다. */
export function MainNav({ items, trailing }: { items: NavItem[]; trailing?: ReactNode }) {
  const pathname = usePathname() ?? "";
  const sheet = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const id = useId();
  const tabs = items.filter((i) => i.tab);
  const rest = items.filter((i) => !i.tab);
  const restCurrent = rest.some((i) => isCurrent(pathname, i));

  // 이동하면 닫는다.
  useEffect(() => sheet.current?.close(), [pathname]);

  // 시트가 떠 있는 동안 뒤 화면이 스크롤되지 않게 한다. 닫힘은 Esc·바깥 누르기·이동 어느 쪽이든 close 사건 하나로 받는다.
  // 열린 채 640px 이상으로 넓어지면 시트는 sm:hidden 으로 사라지는데 모달은 남아 화면 전체가 inert 가 된다 — 그때도 닫는다.
  useEffect(() => {
    const d = sheet.current;
    if (!d) return;
    const onClose = () => { setOpen(false); document.documentElement.style.overflow = ""; };
    const wide = window.matchMedia("(min-width: 640px)");
    const onWide = () => { if (wide.matches) d.close(); };
    d.addEventListener("close", onClose);
    wide.addEventListener("change", onWide);
    return () => { d.removeEventListener("close", onClose); wide.removeEventListener("change", onWide); onClose(); };
  }, []);

  function openSheet() {
    sheet.current?.showModal();
    document.documentElement.style.overflow = "hidden";
    setOpen(true);
  }

  return (
    <nav aria-label="주 메뉴">
      <ul className="hidden flex-wrap items-center gap-x-5 gap-y-2 font-mono text-xs uppercase tracking-[1.4px] sm:flex">
        {items.map((item) => (
          <li key={item.href} className="whitespace-nowrap">
            <Link href={item.href} aria-current={isCurrent(pathname, item) ? "page" : undefined} className="link-nav inline-flex py-1">
              {item.label}
              {item.extra}
            </Link>
          </li>
        ))}
        {trailing ? <li>{trailing}</li> : null}
      </ul>

      <div className="tab-bar sm:hidden">
        <ul className="mx-auto flex max-w-md">
          {tabs.map((item) => (
            <li key={item.href} className="min-w-0 flex-1">
              <Link href={item.href} aria-current={isCurrent(pathname, item) ? "page" : undefined} className="tab-link">
                <span className="relative">
                  {item.icon}
                  {item.tabExtra ?? null}
                </span>
                <span className="max-w-full truncate">{item.short ?? item.label}</span>
              </Link>
            </li>
          ))}
          <li className="min-w-0 flex-1">
            <button type="button" className="tab-link" aria-haspopup="dialog" aria-expanded={open} aria-controls={id} data-current={restCurrent || undefined} onClick={openSheet}>
              <Menu aria-hidden className="size-5" />
              <span>더보기</span>
            </button>
          </li>
        </ul>
      </div>

      <dialog
        ref={sheet}
        id={id}
        aria-label="전체 메뉴"
        className="sheet sm:hidden"
        // 바깥(::backdrop)을 누르면 사건의 대상이 dialog 자신이다. 안쪽은 아래 div 가 꽉 채운다.
        onClick={(e) => { if (e.target === e.currentTarget) e.currentTarget.close(); }}
      >
        <div className="relative px-4 pb-[calc(1rem+env(safe-area-inset-bottom))] pt-2">
          <div className="flex justify-end">
            <button type="button" onClick={() => sheet.current?.close()} className="inline-flex size-11 items-center justify-center rounded-md text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring">
              <X aria-hidden className="size-5" />
              <span className="sr-only">메뉴 닫기</span>
            </button>
          </div>
          <ul className="divide-y divide-border border-y border-border">
            {rest.map((item) => (
              <li key={item.href}>
                <Link href={item.href} aria-current={isCurrent(pathname, item) ? "page" : undefined} className="sheet-link">
                  <span className="text-muted-foreground">{item.icon}</span>
                  {item.label}
                  {item.extra}
                </Link>
              </li>
            ))}
          </ul>
          {trailing ? <div className="mt-4 [&_button]:h-11 [&_button]:w-full [&_button]:text-sm">{trailing}</div> : null}
        </div>
      </dialog>
    </nav>
  );
}
