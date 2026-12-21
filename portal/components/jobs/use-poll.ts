"use client";
import { useEffect, useRef } from "react";

// components/cluster-view.tsx 와 같은 규칙: setInterval 이 아니라 "완료 후 예약" 체인이다.
// 이전 요청이 끝나기 전에 다음 요청이 겹치지 않고, 탭이 숨겨지면 쉬었다가 보이면 즉시 한 번 돈다.
export function usePoll(load: () => Promise<void>, ms: number): void {
  const loadRef = useRef(load);
  loadRef.current = load;

  useEffect(() => {
    let alive = true;
    let inFlight = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const schedule = () => {
      if (timer) { clearTimeout(timer); timer = null; }
      if (!alive || document.visibilityState === "hidden") return;
      timer = setTimeout(tick, ms);
    };
    async function tick() {
      if (inFlight) return;
      inFlight = true;
      try { await loadRef.current(); } finally { inFlight = false; schedule(); }
    }
    const onVisibility = () => {
      if (!alive) return;
      if (document.visibilityState === "hidden") { if (timer) { clearTimeout(timer); timer = null; } }
      else if (!timer) void tick();
    };

    document.addEventListener("visibilitychange", onVisibility);
    void tick();
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [ms]);
}
