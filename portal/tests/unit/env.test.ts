import { describe, it, expect, afterEach } from "vitest";
import { serverEnv, supabasePublicUrl } from "@/lib/env";

const KEYS = ["CODER_URL","CODER_ADMIN_EMAIL","CODER_ADMIN_PASSWORD","SUPABASE_URL","SUPABASE_ANON_KEY","SUPABASE_SERVICE_ROLE_KEY","PORTAL_TOKEN_ENC_KEY","PORTAL_DB_URL"];
const saved: Record<string,string|undefined> = {};
function setAll() { for (const k of KEYS) { saved[k] = process.env[k]; process.env[k] = "x"; } }
afterEach(() => { for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } });

describe("serverEnv", () => {
  it("관리자 자격증명은 토큰이 아니라 email/password를 요구한다", () => {
    setAll();
    const env = serverEnv();
    expect(env.CODER_ADMIN_EMAIL).toBe("x");
    expect(env.CODER_ADMIN_PASSWORD).toBe("x");
    expect(env).not.toHaveProperty("CODER_ADMIN_TOKEN");
  });

  it("CODER_ADMIN_PASSWORD 가 없으면 그 이름을 짚어 실패한다", () => {
    setAll();
    delete process.env.CODER_ADMIN_PASSWORD;
    expect(() => serverEnv()).toThrow(/CODER_ADMIN_PASSWORD/);
  });
});

describe("supabasePublicUrl", () => {
  afterEach(() => { delete process.env.SUPABASE_PUBLIC_URL; });

  it("없으면 null — 필수로 두면 이 값이 빠진 배포에서 포털 전체가 깨진다", () => {
    delete process.env.SUPABASE_PUBLIC_URL;
    expect(supabasePublicUrl()).toBeNull();
  });

  it("공백뿐이어도 null", () => {
    process.env.SUPABASE_PUBLIC_URL = "   ";
    expect(supabasePublicUrl()).toBeNull();
  });

  it("있으면 앞뒤 공백을 걷어 돌려준다", () => {
    process.env.SUPABASE_PUBLIC_URL = " http://100.100.1.10:8090 ";
    expect(supabasePublicUrl()).toBe("http://100.100.1.10:8090");
  });

  it("serverEnv 는 이 값 없이도 성공한다", () => {
    setAll();
    delete process.env.SUPABASE_PUBLIC_URL;
    expect(() => serverEnv()).not.toThrow();
  });
});
