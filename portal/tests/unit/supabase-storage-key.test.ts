import { describe, it, expect } from "vitest";
import { createClient } from "@supabase/supabase-js";
import { authStorageKey } from "@/lib/supabase/storage-key";

describe("authStorageKey", () => {
  it("docker 내부 주소는 sb-supabase-kong-auth-token", () => {
    expect(authStorageKey("http://supabase-kong:8000")).toBe("sb-supabase-kong-auth-token");
  });

  // 이 차이가 곧 버그다: 서버 액션(공개 주소)과 콜백(내부 주소)이 서로 다른 verifier 쿠키를 본다.
  it("tailnet IP 주소는 첫 토막만 써서 sb-100-auth-token 이 된다", () => {
    expect(authStorageKey("http://100.100.1.10:8090")).toBe("sb-100-auth-token");
  });

  // supabase-js 가 규칙을 바꾸면 이 테스트가 먼저 깨져야 한다 — 복제한 규칙이 조용히 어긋나면
  // 라이브에서만 코드 교환이 실패한다.
  it.each(["http://supabase-kong:8000", "http://100.100.1.10:8090"])(
    "supabase-js 가 실제로 쓰는 기본 키와 같다(%s)",
    (url) => {
      const client = createClient(url, "anon", { auth: { persistSession: false, autoRefreshToken: false } });
      expect((client.auth as unknown as { storageKey: string }).storageKey).toBe(authStorageKey(url));
    },
  );
});
