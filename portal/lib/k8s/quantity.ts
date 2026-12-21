// k8s 는 자원 수량을 문자열로 준다(250m, 26197Mi, 2813000000n). 화면에 올리기 전에
// 서버에서 숫자로 정규화한다 — 이 파싱을 클라이언트로 흘리면 컴포넌트마다 중복된다.
// 파싱 실패는 예외가 아니라 0 으로 떨어뜨린다: 한 항목의 이상값 때문에 화면 전체가
// NaN 이 되거나 수집이 중단되면 안 된다.
const BINARY: Record<string, number> = { Ki: 1024, Mi: 1024 ** 2, Gi: 1024 ** 3, Ti: 1024 ** 4, Pi: 1024 ** 5 };
const DECIMAL: Record<string, number> = { k: 1000, M: 1000 ** 2, G: 1000 ** 3, T: 1000 ** 4, P: 1000 ** 5 };

function num(v: string): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

export function parseCpu(q: string): number {
  if (!q) return 0;
  if (q.endsWith("n")) return num(q.slice(0, -1)) / 1e9;   // NodeMetrics 는 나노코어
  if (q.endsWith("u")) return num(q.slice(0, -1)) / 1e6;
  if (q.endsWith("m")) return num(q.slice(0, -1)) / 1000;
  return num(q);
}

export function parseMemory(q: string): number {
  if (!q) return 0;
  for (const [suffix, mult] of Object.entries(BINARY)) {
    if (q.endsWith(suffix)) return num(q.slice(0, -suffix.length)) * mult;
  }
  for (const [suffix, mult] of Object.entries(DECIMAL)) {
    if (q.endsWith(suffix)) return num(q.slice(0, -suffix.length)) * mult;
  }
  return num(q);
}

export function parseCount(q: string | undefined): number {
  return q ? num(q) : 0;
}
