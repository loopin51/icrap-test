"use client";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

/**
 * 되돌릴 수 없는 동작의 확인. 브라우저 기본 confirm 을 쓰지 않는다(그것은 페이지를 막고,
 * 자동화 도구의 동작을 멈춘다). 빨간색도 쓰지 않는다 — DESIGN.md 의 모노크롬을 지키고,
 * 위험은 정확한 이름을 손으로 입력하게 하는 절차로 전달한다.
 * 확인 문구는 쉴 때 강조색을 쓰지 않는다(highlight 는 hover/focus 전용) — 움푹한 코드 상자로 구분한다.
 * form 으로 감싸 이름이 맞으면 Enter 로도 실행된다. 열리자마자 입력칸에 포커스를 준다(누른 버튼 바로 다음 동작이라서).
 */
export function ConfirmInput({
  expected, label, hint, onConfirm, busy,
}: { expected: string; label: string; hint?: string; onConfirm: () => void; busy?: boolean }) {
  const [value, setValue] = useState("");
  const match = value === expected;
  const id = useId();
  return (
    <form
      className="reveal flex flex-col gap-2 rounded-md border border-border-strong bg-card p-3"
      onSubmit={(e) => { e.preventDefault(); if (match && !busy) onConfirm(); }}
    >
      <p className="text-sm font-medium">{label}</p>
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
      <label htmlFor={`${id}-input`} className="text-xs">
        확인하려면 <code className="rounded-sm bg-muted px-1 py-0.5 font-mono">{expected}</code> 를 그대로 입력하십시오.
      </label>
      <Input id={`${id}-input`} value={value} onChange={(e) => setValue(e.target.value)} autoFocus autoComplete="off" spellCheck={false} />
      <div>
        <Button type="submit" disabled={!match || busy} aria-busy={busy}>{busy ? "처리 중…" : "확인"}</Button>
      </div>
    </form>
  );
}
