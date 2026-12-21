export interface StatusAction {
  label: "승인" | "정지 해제" | "정지";
  next: "active" | "suspended";
}

// 원래 상태(rawStatus)로 판정한다 — 만료는 status 를 덮어쓰지 않으므로(effectiveStatus 참고) 만료된
// active 계정의 버튼은 여전히 "정지" 다. 승인은 PATCH { status: "active" } 라 기존 라우트와 감사 기록을
// 그대로 탄다. pending 사용자는 Coder 계정이 없어 planCoderSync 가 건너뛴다.
export function statusActionFor(rawStatus: string | null): StatusAction {
  if (rawStatus === "pending") return { label: "승인", next: "active" };
  if (rawStatus === "suspended") return { label: "정지 해제", next: "active" };
  return { label: "정지", next: "suspended" };
}
