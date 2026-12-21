"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";

// 높이 애니메이션으로 열고 닫는 영역. 닫힐 때도 움직임이 보이도록 닫힘 전환이 끝날 때까지 내용을 붙여 둔다.
// 닫힌 동안은 inert 로 두어 Tab 이 보이지 않는 링크·버튼에 들어가지 않게 한다.
export function Collapse({ open, id, className, children, ...rest }: { open: boolean; id?: string; className?: string; children: ReactNode } & React.HTMLAttributes<HTMLDivElement>) {
  const [mounted, setMounted] = useState(open);
  const [shown, setShown] = useState(open);
  const ref = useRef<HTMLDivElement>(null);
  // React 18 은 inert 를 모른다 — DOM 에 직접 붙인다.
  useEffect(() => {
    if (!ref.current) return;
    if (open) ref.current.removeAttribute("inert");
    else ref.current.setAttribute("inert", "");
  }, [open, mounted]);
  useEffect(() => {
    if (open) {
      setMounted(true);
      // 붙인 다음 프레임에 열어야 0fr → 1fr 전환이 보인다.
      const r = requestAnimationFrame(() => requestAnimationFrame(() => setShown(true)));
      return () => cancelAnimationFrame(r);
    }
    setShown(false);
    const t = setTimeout(() => setMounted(false), 220);
    return () => clearTimeout(t);
  }, [open]);
  if (!mounted) return null;
  return (
    <div ref={ref} id={id} className="collapse-grid" data-open={shown} {...rest}>
      <div className={cn(className)}>{children}</div>
    </div>
  );
}
