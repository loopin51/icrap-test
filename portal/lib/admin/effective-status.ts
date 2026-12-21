// 계정의 실제 상태 판정 — 순수 함수다(DB·env·감사 import 없음). lib/admin/profiles.ts 가 다시 내보낸다.
export type EffectiveStatus = "active" | "pending" | "suspended" | "expired" | "no_profile";

/**
 * 만료는 status 를 덮어쓰지 않는다(spec §2.3) — 두 열을 합쳐 여기서 계산한다.
 * 이 방식은 주기 작업이 필요 없다는 것이 실질적인 이점이다: 만료 시각이 지나는 즉시
 * 효력이 생기고, "만료됐는데 아직 정지 작업이 안 돌아서 여전히 쓸 수 있는" 구멍이 없다.
 */
export function effectiveStatus(
  row: { status: string | null; expires_at: string | Date | null },
  now: Date = new Date(),
): EffectiveStatus {
  if (!row.status) return "no_profile";
  if (row.status !== "active") return row.status as EffectiveStatus;
  if (row.expires_at !== null) {
    const t = new Date(row.expires_at).getTime();
    // F4: 파싱 불가('yesterday'/'epoch'/'-infinity' 같은 postgres 는 받아도 JS Date 는
    // 못 읽는 값) 은 NaN 이 되고, `NaN <= now` 는 false 라 그냥 두면 "active" 로 새서
    // 마지막 관리자 잠금 가드를 우회할 수 있었다. 닫는 쪽으로 넘어뜨린다.
    if (Number.isNaN(t) || t <= now.getTime()) return "expired";
  }
  return "active";
}
