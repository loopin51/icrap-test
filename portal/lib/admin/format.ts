/**
 * 마지막 접속으로부터 지난 시간. ⚠️ lib/cluster/format.ts 를 건드리지 않는다 —
 * 그쪽 formatCores 는 /cluster 의 근사 집계용으로 소수점 첫째 자리에서 반올림하도록
 * 짜여 있고, /cluster 가 그 동작에 의존한다.
 */
export function formatIdle(lastUsedAt: string, now: Date = new Date()): string {
  const ms = now.getTime() - new Date(lastUsedAt).getTime();
  if (ms < 60_000) return "방금";
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 60) return `${minutes}분 전`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}시간 전`;
  return `${Math.floor(hours / 24)}일 전`;
}

/** 코어는 소수 둘째 자리까지 보여준다 — 0.02 와 0 을 구분해야 회수 판단이 선다. */
export function formatCoresExact(v: number): string {
  return `${v.toFixed(2)} 코어`;
}

export function formatGiB(bytes: number): string {
  return `${(bytes / 1024 ** 3).toFixed(1)} GiB`;
}

/** 그 시각부터 지금까지의 길이("3일", "5시간", "12분"). 생성일·켠 지 표시용. 모르면 "—". */
export function formatAge(iso: string | null, now: Date = new Date()): string {
  if (!iso) return "—";
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "—";
  const minutes = Math.floor((now.getTime() - t) / 60_000);
  if (minutes < 1) return "1분 미만";
  if (minutes < 60) return `${minutes}분`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}시간`;
  return `${Math.floor(hours / 24)}일`;
}
