"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";

// 좁은 화면에서 가로로 스크롤되는 표. 실제로 넘칠 때만 키보드 포커스를 받게 해(tabIndex=0) 화살표로 옆으로 볼 수 있게 한다 —
// 늘 포커스를 받게 하면 넓은 화면에서 표마다 쓸모없는 Tab 정지가 하나씩 생긴다(axe scrollable-region-focusable).
export function ScrollX({ children, className }: { children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [scrolls, setScrolls] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const check = () => setScrolls(el.scrollWidth > el.clientWidth + 1);
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => ro.disconnect();
  }, []);
  return (
    <div
      ref={ref}
      className={className}
      // role="region" 은 두지 않는다 — 표마다 같은 이름의 영역이 생겨 랜드마크가 겹친다(axe landmark-unique).
      tabIndex={scrolls ? 0 : undefined}
    >
      {children}
    </div>
  );
}
