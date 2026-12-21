// 회수 예고 — 클라이언트 컴포넌트도 쓰는 순수 부분. 서버 전용 모듈(pg 등)을 여기 두지 않는다.
import { formatKstDateTime } from "@/lib/kst";

export interface ReclaimNotice {
  deadline: string; // ISO
  reason: string;
  scheduledAt: string;
  scheduledByEmail: string;
}

// 고를 수 있는 기한. 자유 입력을 받지 않는 이유: "어제" 같은 과거 기한이나 몇 년 뒤 기한은 예고라는
// 목적에 맞지 않고, 화면 두 곳(관리자·연구원)이 같은 선택지를 보여 줘야 설명이 쉽다.
export const RECLAIM_DAY_CHOICES = [1, 3, 7, 14] as const;
export const RECLAIM_REASON_MAX = 500;

export type ReclaimPhase = "scheduled" | "due";

// 남은 시간은 올림한 날수다 — 23시간 남았을 때 "D-0" 이면 오늘 사라지는 것으로 읽힌다.
export function reclaimPhase(deadline: string, now: number = Date.now()): { phase: ReclaimPhase; daysLeft: number } {
  const ms = Date.parse(deadline) - now;
  if (!Number.isFinite(ms) || ms <= 0) return { phase: "due", daysLeft: 0 };
  return { phase: "scheduled", daysLeft: Math.ceil(ms / 86_400_000) };
}

/** 서버(UTC 컨테이너)와 브라우저가 같은 글자를 내도록 KST 로 고정한다(lib/kst.ts). 알림 본문에도 그대로 들어간다. */
export function formatDeadline(deadline: string): string {
  return formatKstDateTime(deadline);
}
