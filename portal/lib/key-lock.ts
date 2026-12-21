// 같은 키의 작업을 한 번에 하나씩 돌린다. 워크스페이스 개수 제한은 "세고 → 만든다" 라, 같은 사람의 생성
// 요청 둘이 겹치면 둘 다 한도 아래로 세고 둘 다 만든다. 이 잠금이 그 사이를 막는다.
// ⚠️ 프로세스 안에서만 유효하다. 포털은 컨테이너 하나로 돈다(portal/docker) — 여러 개로 늘리면 DB
// advisory lock 같은 프로세스 밖 잠금으로 바꿔야 한다.
const tails = new Map<string, Promise<unknown>>();

export async function withKeyLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = tails.get(key) ?? Promise.resolve();
  const run = prev.then(fn, fn);
  // 실패도 다음 차례를 막지 않게 삼킨 꼬리를 남긴다. 마지막 차례가 끝나면 키를 지운다(메모리 누수 방지).
  const tail = run.catch(() => {});
  tails.set(key, tail);
  try {
    return await run;
  } finally {
    if (tails.get(key) === tail) tails.delete(key);
  }
}
