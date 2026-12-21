import { NextResponse } from "next/server";
import { requireActiveUser, gateResponse } from "@/lib/admin/guard";
import { clusterConfig, makeK8sClient } from "@/lib/k8s/client";
import { collectCluster } from "@/lib/cluster/collect";
import { tokenDaysRemaining } from "@/lib/k8s/token-expiry";

// /dashboard 와 완전히 분리된 라우트다 — 클러스터를 못 읽어도 워크스페이스 조작은 멀쩡해야 한다.
// 인증은 유효 상태까지 본다(requireActiveUser) — 세션만 보면 관리자가 정지시킨 계정도
// 열린 탭으로 5초마다 스냅샷을 계속 받아 간다(spec §3.2). 다만 userCoder() 는 쓰지 않는다.
// userCoder() 는 requireActiveUser() 위에 Coder 관리자 로그인 + per-user identity 조회·
// 봉인 해제 + (identity 가 없으면) createUser·토큰 발급까지 얹는다. 5초 폴링(spec §8)에서
// 그 얹힌 부분까지 매번 하면 열린 탭 하나가 분당 GoTrue 12회 + pg 12회를 추가로 유발하고,
// Coder 가 죽어 있으면 처음 여는 사용자가 (userCoder() 가 try/catch 밖에 있어) 500 을
// 받는다. requireActiveUser() 자체는 세션 조회 + 프로필 SELECT 한 번뿐이라 이 비용에
// 해당하지 않는다. 이 라우트는 워크스페이스 조작과 완전히 독립이어야 하므로 유효 상태
// 확인까지만 하고 끝낸다.

// 이 라우트는 5초마다 폴링된다 — 어디에도 캐시되면 안 된다. 2026-09-05 실측에서 응답에
// cache-control 도 etag 도 last-modified 도 없었다. 검증자가 하나도 없으면 브라우저는 대개
// 매번 다시 받아오지만 그건 휴리스틱에 기대는 것이고, 앞단에 Traefik 같은 리버스프록시가
// 붙는 순간(SP4 의 남은 선택지) 폴링이 통째로 캐시에 먹혀 화면이 굳는다. 명시해 둔다.
// 오류 응답에도 붙이는 이유: 캐시되면 클러스터가 복구된 뒤에도 오류 화면이 남는다.
const NO_STORE = { "Cache-Control": "no-store" };

export async function GET() {
  const gate = await requireActiveUser();
  if (!gate.ok) {
    const res = gateResponse(gate);
    for (const [k, v] of Object.entries(NO_STORE)) res.headers.set(k, v);
    return res;
  }

  const cfg = clusterConfig();
  // 설정 누락과 장애를 구분한다 — 둘을 같은 오류로 보여주면 무엇을 고쳐야 할지 알 수 없다.
  if (!cfg) return NextResponse.json({ error: "cluster_not_configured" }, { status: 503, headers: NO_STORE });

  try {
    const snapshot = await collectCluster(makeK8sClient(cfg));
    // 만료 임박 경고는 수집기가 아니라 여기서 붙인다 — 수집기는 클러스터를 읽는 일만 하고
    // 자격증명은 모른다. 토큰 값 자체는 응답에 절대 싣지 않는다(남은 일수만).
    return NextResponse.json({ ...snapshot, tokenDaysRemaining: tokenDaysRemaining(cfg.token) }, { headers: NO_STORE });
  } catch (e) {
    // 업스트림 원문(내부 주소·서비스 계정 이름이 든다)은 로그에만 남기고 응답에는 안정된 코드만 싣는다 — 이 라우트는
    // 연구원도 부른다. /api/v1/cluster 와 같은 규칙이다.
    const status = (e as { status?: number }).status;
    console.error(`[api/cluster] collect failed (status=${status ?? "none"}):`, (e as Error).message);
    // 토큰은 90일마다 만료된다(spec §4). 만료를 일반 오류로 뭉개면 원인 찾는 데 시간이 든다.
    if (status === 401 || status === 403) {
      return NextResponse.json({ error: "cluster_token_expired" }, { status: 502, headers: NO_STORE });
    }
    return NextResponse.json({ error: "cluster_unreachable" }, { status: 502, headers: NO_STORE });
  }
}
