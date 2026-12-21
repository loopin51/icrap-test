// 클러스터 읽기 토큰은 90일 만료이고 **자동 갱신이 불가능하다** — TokenRequest 를 부르려면
// 이미 인증된 자격증명이 필요해 순환이 된다(spec §4). 이 리포는 만료 토큰에 두 번 당했으므로
// 만료를 "터진 뒤에 읽히는 실패" 가 아니라 "터지기 전에 보이는 경고" 로 만든다.
//
// 문서에 적어둔 날짜는 갱신을 잊으면 낡는다. 토큰의 JWT `exp` 는 낡지 않는다 — 그래서 이쪽을 읽는다.
// ⚠️ 서명은 검증하지 않는다. 우리가 우리 자신에게 발급받아 보관 중인 토큰의 남은 수명을 읽을
//    뿐이고, 신뢰 판단에 쓰지 않는다.
//
// 알 수 없을 때 반드시 null 을 돌려준다. 큰 수를 돌려주면 경고가 영원히 안 뜬다 —
// 이 프로젝트가 반복해서 만난 "판정 불가를 그럴듯한 값으로 뭉개기" 와 같은 함정이다.
export function tokenDaysRemaining(token: string, now: Date = new Date()): number | null {
  const exp = tokenExpSeconds(token);
  if (exp === null) return null;

  const msLeft = exp * 1000 - now.getTime();
  return Math.floor(msLeft / 86_400_000);
}

// JWT 의 exp(초). 알림 수집기가 경보 키에 쓴다 — 토큰을 갈면 exp 가 바뀌어 새 토큰 기준으로 다시 알린다.
export function tokenExpSeconds(token: string): number | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;

  let claims: unknown;
  try {
    claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
  } catch {
    return null;
  }

  const exp = (claims as { exp?: unknown })?.exp;
  return typeof exp === "number" && Number.isFinite(exp) ? exp : null;
}
