import { Pool } from "pg";

// platform 스키마는 PostgREST 에 노출하지 않는다(토큰 테이블 coder_identity 를 공개 REST
// 표면에 올리지 않기 위함). 접근은 이 직접 연결뿐이다. 인증(GoTrue)만 supabase-js 를 쓴다.
// 풀은 프로세스에 하나만 둔다 — 모듈마다 새로 만들면 연결이 배로 늘어난다.
let pool: Pool | null = null;

export function getPool(): Pool {
  if (!pool) {
    const url = process.env.PORTAL_DB_URL;
    if (!url) throw new Error("Missing required env: PORTAL_DB_URL");
    // ⚠️ 트랜잭션 연결(connect())을 쥔 채 getPool() 로 연결을 하나 더 빌리지 말 것. 그런 요청이 동시에 몰리면 풀 4개를
    // 나눠 쥐고 서로를 기다려 포털 전체가 멈춘다(터미널 로그인 poll 4건으로 재현했다). 트랜잭션 안의 읽기·쓰기는 그 연결로 하고,
    // 롤백돼도 남아야 하는 감사 기록이나 외부 호출은 트랜잭션 밖에서 한다(lib/cli-login.ts 의 poll 이 그 모양이다).
    pool = new Pool({ connectionString: url, max: 4 });
  }
  return pool;
}
