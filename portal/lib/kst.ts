// 화면에 보이는 시각은 전부 KST 로 고정한다(이 랩은 한국에 있다).
// toLocaleString·Intl 을 쓰지 않는 이유: 서버(Node 의 ICU)와 브라우저가 같은 값을 다른 글자로 쓴다 — 실측: 포털 컨테이너는
// "2026. 10. 08. PM 04:14", 브라우저는 "오후 04:14". 서버가 렌더한 클라이언트 컴포넌트에서 이 차이는 하이드레이션 오류(#418·#423·#425)가 된다.
// 컨테이너는 UTC 라 getHours() 같은 로컬 시각 함수도 쓰면 안 된다(감사 기록이 9시간 어긋나 보였다).
// 한국은 일광 절약 시간이 없으므로 고정 오프셋으로 충분하다.
const KST_OFFSET_MS = 9 * 3_600_000;

type Input = string | number | Date;

function kstParts(input: Input) {
  const t = input instanceof Date ? input.getTime() : typeof input === "number" ? input : Date.parse(input);
  if (!Number.isFinite(t)) return null;
  const d = new Date(t + KST_OFFSET_MS);
  const p = (n: number) => String(n).padStart(2, "0");
  return {
    date: `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`,
    monthDay: `${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`,
    hm: `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`,
    s: p(d.getUTCSeconds()),
  };
}

/** "2026-10-08 16:14"(seconds 면 ":05" 까지). 읽을 수 없는 값은 원문 그대로 돌려준다. */
export function formatKstDateTime(input: Input, opts: { seconds?: boolean } = {}): string {
  const k = kstParts(input);
  if (!k) return String(input);
  return `${k.date} ${k.hm}${opts.seconds ? `:${k.s}` : ""}`;
}

/** "2026-10-08". */
export function formatKstDate(input: Input): string {
  const k = kstParts(input);
  return k ? k.date : String(input);
}

/** "16:14"(seconds 면 "16:14:05"). */
export function formatKstTime(input: Input, opts: { seconds?: boolean } = {}): string {
  const k = kstParts(input);
  if (!k) return String(input);
  return `${k.hm}${opts.seconds ? `:${k.s}` : ""}`;
}

/** "10-08 16:14" — 날짜가 짧게 필요한 곳(그래프 축). */
export function formatKstMonthDayTime(input: Input): string {
  const k = kstParts(input);
  return k ? `${k.monthDay} ${k.hm}` : String(input);
}
