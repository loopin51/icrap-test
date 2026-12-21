import { NextResponse } from "next/server";
import { requireActiveUser, gateResponse } from "@/lib/admin/guard";

/**
 * 기존 워크스페이스 라우트용. 그 라우트들은 `userCoder()` 만 부르고 실패를 `null` 하나로
 * 받으므로, 미인증(401)과 유효하지 않음(403)을 구분할 수 없다 — spec §3.2 의 갈래 표가
 * 요구하는 구분이다. 실패했을 때만 게이트를 한 번 더 돌려 이유를 알아낸다.
 * ⚠️ 정상 경로에는 비용이 없다. 게이트가 두 번 도는 것은 이미 실패한 요청뿐이다.
 *
 * ⚠️ 이 함수를 `lib/admin/guard.ts` 안에 두지 않는다(의도적). `guard.ts` 자신이
 * `requireActiveUser` 를 내부에서 직접(같은 모듈 자기참조로) 호출하면, 테스트가
 * `vi.mock("@/lib/admin/guard", async (importOriginal) => ({ ...(await importOriginal()),
 * requireActiveUser: vi.fn() }))` 처럼 `importOriginal` 스프레드로 그 모듈을 부분
 * 모킹해도 그 내부 호출은 항상 진짜 구현에 바인딩된 채로 남는다 — vitest/vite-node 가
 * `importOriginal()` 로 만든 "원본" 모듈 인스턴스는 자신의 의존성 그래프 전체(자기 자신을
 * 다시 가리키는 동적 import 포함)를 모킹이 꺼진 채로 해석하기 때문이다(실측 확인: 직접
 * 호출·동적 self-import·정적 self-import·guard.ts 를 통한 재-export 네 가지 모두
 * 동일하게 진짜 구현을 호출했다). 이 함수처럼 guard.ts 를 **정상적으로 import** 하는
 * 별도 파일에 두어야만 그 import 가 모킹의 적용을 받는다.
 */
export async function userCoderFailureResponse(): Promise<NextResponse> {
  const gate = await requireActiveUser();
  // 여기 도달했다는 것은 userCoder() 가 null 을 준 것이다. 그 사이에 상태가 바뀌어 게이트가
  // 통과하더라도(경합) 요청은 실패시켜야 한다 — 열어 주는 쪽으로 넘어지면 안 된다.
  return gateResponse(gate.ok ? { ok: false, reason: "inactive" } : gate);
}
