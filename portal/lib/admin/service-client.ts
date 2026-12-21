import { randomBytes } from "node:crypto";
import { createClient } from "@supabase/supabase-js";

/**
 * GoTrue admin API 전용 supabase 클라이언트.
 *
 * ⚠️ platform 스키마 접근에는 쓰지 않는다 — 그쪽은 PORTAL_DB_URL 직접 연결(lib/db.ts)이
 * 유일한 경로다(토큰 테이블을 공개 REST 표면에 올리지 않기 위함). 이 클라이언트는 계정
 * 생성·삭제·비밀번호 재설정처럼 GoTrue 가 주인인 일에만 쓴다.
 */
export function serviceClient() {
  return createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

const TEMP_PASSWORD_LEN = 24;

/**
 * 관리자가 화면에서 한 번 보고 대면으로 전달하는 임시 비밀번호.
 *
 * base64url 에서 헷갈리는 글자를 빼지 않는다 — 복사해 전달하는 값이라 손으로 옮겨 적을
 * 일이 없다. 길이로 강도를 확보한다.
 */
export function tempPassword(): string {
  return randomBytes(18).toString("base64url").slice(0, TEMP_PASSWORD_LEN).padEnd(TEMP_PASSWORD_LEN, "x");
}
