"use client";
import { useState } from "react";
import { Check, Copy } from "lucide-react";
import { Button, type ButtonProps } from "@/components/ui/button";

// 한 번만 보여 주는 비밀값(토큰·임시 비밀번호)은 손으로 긁다 놓치기 쉽다 — 복사 버튼을 붙인다.
// 클립보드를 못 쓰는 환경(http 의 tailnet 주소 등)이면 버튼이 실패를 말하고, 값은 그대로 선택해 복사할 수 있다.
export function CopyButton({ value, label = "복사", ...props }: ButtonProps & { value: string; label?: string }) {
  const [state, setState] = useState<"idle" | "done" | "failed">("idle");
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setState("done");
    } catch {
      setState("failed");
    }
    setTimeout(() => setState("idle"), 2000);
  }
  return (
    <Button type="button" variant="outline" size="sm" onClick={() => void copy()} {...props}>
      {state === "done" ? <Check aria-hidden /> : <Copy aria-hidden />}
      <span aria-live="polite">{state === "done" ? "복사됨" : state === "failed" ? "직접 선택해 복사하세요" : label}</span>
    </Button>
  );
}

/** 비밀값 상자: 고정폭 글자 + 복사 버튼. 강조색은 쓰지 않는다(DESIGN.md: highlight 는 hover/focus 전용). */
export function SecretValue({ value, note }: { value: string; note?: string }) {
  return (
    <div className="reveal flex flex-col gap-2 rounded-md border border-border-strong bg-muted/60 p-3">
      {note ? <p className="text-xs">{note}</p> : null}
      <div className="flex flex-wrap items-center gap-2">
        <code className="min-w-0 flex-1 select-all break-all font-mono text-sm">{value}</code>
        <CopyButton value={value} />
      </div>
    </div>
  );
}
