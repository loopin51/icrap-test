// /cluster 의 "지금 살아 있다"를 보이기 위한 표시 전용 포매터다.
//
// 왜 lib/cluster/format.ts 를 고치지 않고 따로 두는가: 그쪽 반올림 동작에 큐 테이블·점유
// 목록·템플릿 스펙 카드(lib/template-spec.ts)가 이미 의존한다. 근사 집계에는 그 거칠기가
// 맞다 — 쿼터 값은 원래 상수라 자릿수를 늘리면 잡음만 는다.
//
// 여기 함수들은 반대의 문제를 푼다. 2026-09-05 실측에서 유휴 노드(24코어/62.6GiB)의 화면이
// 75초 동안 사실상 한 글자도 바뀌지 않았다. 폴링도 수집도 정상이었고, 원인은 순전히 표시
// 해상도였다 — 메모리 실사용은 ~40MiB 씩 움직이는데 GiB 소수점 첫째 자리는 ~107MiB 마다
// 한 번 움직이고, 막대의 정수 퍼센트는 그보다도 둔하다. 그래서 살아 있는 화면과 굳은
// 화면을 사용자가 구분할 수 없었다.
//
// ⚠️ 이 파일의 함수를 큐 테이블이나 템플릿 스펙 카드에 쓰지 말 것. 상수에 가까운 값에
// 자릿수를 늘리면 정보가 아니라 잡음이다.

// 정수를 그대로 두는 것은 기존 formatCores 와 같다 — allocatable 이 "24.00" 으로 보이면
// 그 자체가 잡음이다. 소수는 자릿수를 고정한다(가변이면 폭이 튀어 값이 바뀐 것처럼 보인다).
export function formatCoresFine(v: number): string {
  return Number.isInteger(v) ? String(v) : v.toFixed(2);
}

export function formatBytesFine(v: number): string {
  if (v === 0) return "0 B";
  const units = [["GiB", 1024 ** 3], ["MiB", 1024 ** 2], ["KiB", 1024]] as const;
  for (const [unit, size] of units) {
    if (v >= size) {
      const n = v / size;
      return `${Number.isInteger(n) ? n : n.toFixed(2)} ${unit}`;
    }
  }
  return `${v} B`;
}

// 소수점 한 자리까지만 남긴다. 두 자리를 줘도 CSS 서브픽셀에 묻혀 화면에서는 구분되지 않는다.
// 상한 100 과 0 나누기 방어는 기존 percent 와 같은 이유로 유지한다 — 막대가 컨테이너를
// 넘치면 안 되고, allocatable 이 0 인 노드가 NaN 을 만들면 안 된다.
export function percentFine(value: number, total: number): number {
  if (!total) return 0;
  return Math.min(100, Math.round((value / total) * 1000) / 10);
}

// 수집 시각을 로컬 시간대의 HH:MM:SS 로 만든다. 이 화면에서 유일하게 "확실히 매번 바뀌는"
// 값이라, 값이 그대로일 때 폴링이 도는 중인지 멈춘 것인지를 가르는 근거가 된다.
//
// hour12:false 를 명시하는 이유: 로케일 기본값에 맡기면 "오후 9:28:06" 처럼 폭이 들쭉날쭉해
// 모노스페이스 정렬이 깨지고, 초 단위 변화가 눈에 덜 띈다.
//
// 서버에서 렌더링되지 않으므로 시간대 불일치로 인한 hydration 오류는 없다 — ClusterView 는
// snap 이 null 인 동안 "불러오는 중…" 만 그리고, collectedAt 은 클라이언트 폴링 이후에야 온다.
export function formatClockTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleTimeString("ko-KR", { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" });
}
