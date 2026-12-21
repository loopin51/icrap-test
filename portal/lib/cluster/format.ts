// DESIGN.md: 색은 상태 표시에만 쓰고 장식으로 쓰지 않는다. 그래서 "요청"과 "사용"을
// 색이 아니라 **잉크 농도**로 구분한다 — 옅은 층(70% 잉크)이 요청(스케줄링을 막는 값),
// 그 위에 겹쳐 그리는 진한 층(100% 잉크)이 실사용. 둘이 벌어져 보이는 것이 이 화면의 핵심 정보다.
export function formatCores(v: number): string {
  return Number.isInteger(v) ? String(v) : v.toFixed(1);
}

export function formatBytes(v: number): string {
  if (v === 0) return "0 B";
  const units = [["GiB", 1024 ** 3], ["MiB", 1024 ** 2], ["KiB", 1024]] as const;
  for (const [unit, size] of units) {
    if (v >= size) {
      const n = v / size;
      return `${Number.isInteger(n) ? n : n.toFixed(1)} ${unit}`;
    }
  }
  return `${v} B`;
}

export function percent(value: number, total: number): number {
  if (!total) return 0;
  return Math.min(100, Math.round((value / total) * 100));
}
