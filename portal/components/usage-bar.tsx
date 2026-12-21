import { percentFine } from "@/lib/cluster/live-format";

// DESIGN.md: 색은 상태 표시에만 쓰고 장식으로 쓰지 않는다. 그래서 "요청"과 "사용"을
// 색이 아니라 **잉크 농도**로 구분한다 — 옅은 층(70% 잉크)이 요청(스케줄링을 막는 값),
// 그 위에 겹쳐 그리는 진한 층(100% 잉크)이 실사용. 둘이 벌어져 보이는 것이 이 화면의 핵심 정보다.
//
// 이 컴포넌트는 /cluster 노드 카드 전용이다. 그래서 percent 가 아니라 percentFine 을 쓴다 —
// 정수 퍼센트로는 유휴 노드의 변동(실측 6.76% vs 7.27%)이 같은 값으로 뭉개져 막대가 한
// 픽셀도 움직이지 않는다. 자세한 근거는 lib/cluster/live-format.ts 의 파일 주석 참고.
export function UsageBar({ label, requested, used, total, format }: {
  label: string;
  requested: number;
  used: number | null;
  total: number;
  format: (v: number) => string;
}) {
  return (
    <div className="mb-3">
      <div className="mb-1 flex items-baseline justify-between gap-3 font-mono text-xs">
        <span className="uppercase tracking-[1.4px] text-muted-foreground">{label}</span>
        <span className="whitespace-nowrap text-right">
          {format(requested)} / {format(total)}
          {used !== null && <span className="text-muted-foreground"> · 실사용 {format(used)}</span>}
        </span>
      </div>
      {/* 막대는 보조 표현이다 — 숫자는 위 줄에 글로 있다. 화면 읽기 프로그램에는 요청 비율을 meter 로 알린다. */}
      <div
        role="meter"
        aria-label={`${label} 요청`}
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={Math.min(requested, total)}
        aria-valuetext={`${format(requested)} / ${format(total)}${used !== null ? `, 실사용 ${format(used)}` : ", 실사용 측정 불가"}`}
        className="relative h-2 w-full overflow-hidden rounded-full bg-muted"
      >
        <div className="bar-fill absolute inset-y-0 left-0 bg-foreground/70" style={{ width: `${percentFine(requested, total)}%` }} />
        {used !== null && (
          <div className="bar-fill absolute inset-y-0 left-0 bg-foreground" style={{ width: `${percentFine(used, total)}%` }} />
        )}
      </div>
    </div>
  );
}
