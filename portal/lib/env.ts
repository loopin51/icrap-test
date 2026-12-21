// 관리자 자격증명이 토큰이 아니라 email/password 인 이유: Coder 가 관리자 역할 사용자의 API
// 토큰 수명을 max-admin-token-lifetime(이 배포는 7일)으로 제한해, env 에 박아둔 토큰은 반드시
// 주기적으로 죽는다. 포털이 직접 로그인해 세션을 갱신한다 — lib/coder/admin-session.ts 참고.
const REQUIRED = ["CODER_URL", "CODER_ADMIN_EMAIL", "CODER_ADMIN_PASSWORD", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "PORTAL_TOKEN_ENC_KEY"] as const;
type Key = (typeof REQUIRED)[number];

export function serverEnv(): Record<Key, string> {
  const out = {} as Record<Key, string>;
  for (const k of REQUIRED) {
    const v = process.env[k];
    if (!v) throw new Error(`Missing required env: ${k}`);
    out[k] = v;
  }
  return out;
}

// 선택적이다. REQUIRED 에 넣으면 안 된다 — 넣는 순간 env 가 빠지면 포털 전체가 부팅에
// 실패한다(/cluster 의 k8s env 세 개와 같은 원칙).
export function adminEmails(): string[] {
  return (process.env.PORTAL_ADMIN_EMAILS ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

// 브라우저가 닿는 supabase 주소다(GitHub 로그인의 authorize URL 을 만든다). SUPABASE_URL 은
// docker 내부 호스트명이라 브라우저가 못 찾으므로 둘을 합치지 말 것.
// 선택적이다. REQUIRED 에 넣으면 이 값이 빠진 배포에서 GitHub 로그인만이 아니라 포털 전체가 깨진다.
export function supabasePublicUrl(): string | null {
  return process.env.SUPABASE_PUBLIC_URL?.trim() || null;
}

// 인터넷에서 닿는 Coder 주소(예: https://coder.example.test — 라즈베리파이 NPM 이 tailnet 의 Coder 로 넘긴다).
// 포털을 공개 도메인으로 연 사람의 "열기" 가 이 주소로 간다(app/api/workspaces/[id]/open, app/lab-portal/open).
// 선택적이다. 없으면 공개 도메인에서의 "열기" 는 예전처럼 같은 호스트의 30080 으로 가고, 닿지 않는다.
export function coderPublicUrl(): string | null {
  const v = process.env.CODER_PUBLIC_URL?.trim();
  return v ? v.replace(/\/+$/, "") : null;
}
