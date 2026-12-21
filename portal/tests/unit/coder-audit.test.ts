import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { CoderAdminClient, CoderAuditLog } from "@/lib/coder/admin-client";
import { fromCoderAudit } from "@/lib/admin/coder-audit";

// 2026-10-04 라이브 Coder(v2.35.1) /api/v2/audit 응답의 모양을 그대로 옮긴 줄들(id 만 바꿨다).
const BROWSER = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36";
const log = (over: Partial<CoderAuditLog>): CoderAuditLog => ({
  id: "00000000-0000-0000-0000-000000000001",
  time: "2026-10-04T13:55:16.997216Z",
  ip: "10.42.0.1",
  user_agent: "node",
  resource_type: "workspace_build",
  resource_id: "92371b43-0bf4-480c-88fe-8bad1ff740ad",
  resource_target: "",
  action: "delete",
  status_code: 200,
  additional_fields: { build_number: "4", build_reason: "initiator", workspace_id: "1b73eac6-22a7-4e07-a344-fea5f91ebbe1", workspace_name: "LLM", workspace_owner: "" },
  user: { id: "aec0ea9f-85ae-43a0-b9e9-7ca38b207b0d", username: "admin" },
  ...over,
});
const ALICE = "c0de0000-0000-0000-0000-00000000a11c";
const actors = new Map([[ALICE, { userId: "11111111-1111-1111-1111-111111111111", email: "alice@lab.local" }]]);

describe("fromCoderAudit", () => {
  it("워크스페이스 빌드: 대상은 워크스페이스 id, 이름·빌드 사유를 남기고 Coder 시각을 쓴다", () => {
    const e = fromCoderAudit(log({}), actors)!;
    expect(e).toMatchObject({
      action: "coder_workspace_build_delete", targetType: "workspace", targetId: "1b73eac6-22a7-4e07-a344-fea5f91ebbe1",
      createdAt: "2026-10-04T13:55:16.997216Z", actorUserId: null,
    });
    expect(e.detail).toMatchObject({ source: "coder", coderAuditId: "00000000-0000-0000-0000-000000000001", coderUser: "admin", name: "LLM", buildReason: "initiator" });
    expect(e.detail).not.toHaveProperty("actorEmail"); // Coder admin 은 포털 사람과 이어지지 않는다
  });

  it("포털 사람과 이어지는 Coder 사용자면 행위자를 포털 사용자로 둔다", () => {
    const e = fromCoderAudit(log({ resource_type: "workspace", action: "create", user: { id: ALICE, username: "alice-lab-local" } }), actors)!;
    expect(e).toMatchObject({ action: "coder_workspace_create", actorUserId: "11111111-1111-1111-1111-111111111111" });
    expect(e.detail.actorEmail).toBe("alice@lab.local");
  });

  it("실패한 요청(4xx/5xx)은 _failed 를 붙인다", () => {
    expect(fromCoderAudit(log({ resource_type: "workspace_build", action: "start", status_code: 500 }), actors)!.action).toBe("coder_workspace_build_start_failed");
  });

  it("api_key 는 포털이 서버에서 만든 것(브라우저 아님)은 버리고, 브라우저 로그인은 남긴다", () => {
    expect(fromCoderAudit(log({ resource_type: "api_key", action: "login", user_agent: "node" }), actors)).toBeNull();
    expect(fromCoderAudit(log({ resource_type: "api_key", action: "create", user_agent: "" }), actors)).toBeNull();
    const human = fromCoderAudit(log({ resource_type: "api_key", action: "login", user_agent: BROWSER, resource_id: "key-1" }), actors)!;
    expect(human).toMatchObject({ action: "coder_api_key_login", targetType: "user", targetId: "aec0ea9f-85ae-43a0-b9e9-7ca38b207b0d" });
    expect(human.detail.userAgent).toContain("Mozilla");
  });

  it("템플릿과 그 밖의 자원은 template·system 으로 나눈다", () => {
    expect(fromCoderAudit(log({ resource_type: "template_version", action: "create", additional_fields: {} }), actors)!.targetType).toBe("template");
    expect(fromCoderAudit(log({ resource_type: "license", action: "create", additional_fields: null }), actors)!.targetType).toBe("system");
  });
});

// ── 실제 postgres 로 가져오기·중복 방지를 본다 ────────────────────────────────
const NAME = "portal-coder-audit-test";
const PORT = 55450;
const U = "11111111-1111-1111-1111-111111111111";
function psql(input: string): void {
  execSync(`docker exec -i ${NAME} psql -U postgres -v ON_ERROR_STOP=1`, { input, stdio: ["pipe", "ignore", "inherit"] });
}
const value = (q: string) => execSync(`docker exec -i ${NAME} psql -U postgres -tA`, { input: q }).toString().trim();
const sql = (f: string) => readFileSync(path.resolve(__dirname, `../../supabase/migrations/${f}`), "utf8");

beforeAll(() => {
  // -v 필수: 없으면 익명 볼륨이 고아로 남는다.
  execSync(`docker rm -f -v ${NAME} 2>/dev/null || true`, { stdio: "ignore" });
  execSync(`docker run -d --name ${NAME} -p 127.0.0.1:${PORT}:5432 -e POSTGRES_PASSWORD=pw postgres:16`, { stdio: "ignore" });
  // -h 127.0.0.1(TCP) 필수: 이미지가 초기화 중 띄우는 임시 서버는 소켓만 열고 곧 내려간다. 소켓으로 재면 그 서버를
  // 준비됨으로 보고, 재시작하는 틈에 psql 이 연결 실패(exit 2)한다(느린 CI 러너에서 실측).
  execSync(`for i in $(seq 1 30); do docker exec ${NAME} pg_isready -h 127.0.0.1 -U postgres && break; sleep 1; done`);
  psql(
    "create schema if not exists auth; create table if not exists auth.users(id uuid primary key, email text); " +
      "create or replace function auth.uid() returns uuid language sql stable as $fn$ select null::uuid $fn$; " +
      `insert into auth.users(id, email) values ('${U}', 'alice@lab.local');`,
  );
  psql(sql("0001_platform_schema.sql"));
  psql(sql("0002_admin_schema.sql"));
  for (let i = 0; i < 2; i++) psql(sql("0009_audit_coder_import.sql")); // 멱등성
  psql(`insert into platform.coder_identity (user_id, coder_user_id, coder_username, coder_token) values ('${U}', '${ALICE}', 'alice-lab-local', 'sealed');`);
  process.env.PORTAL_DB_URL = `postgres://postgres:pw@127.0.0.1:${PORT}/postgres`;
}, 180_000);

afterAll(async () => {
  const { getPool } = await import("@/lib/db");
  await getPool().end();
  execSync(`docker rm -f -v ${NAME}`, { stdio: "ignore" });
});

beforeEach(() => psql("delete from platform.audit_log;"));

// 최신순으로 주는 가짜 Coder. offset/limit 을 실제처럼 따른다.
function fakeCoder(all: CoderAuditLog[]) {
  const sorted = [...all].sort((a, b) => b.time.localeCompare(a.time));
  const listAuditLogs = vi.fn(async ({ dateFrom, offset, limit }: { dateFrom: string | null; offset: number; limit: number }) => {
    const pool = dateFrom ? sorted.filter((l) => l.time.slice(0, 10) >= dateFrom) : sorted;
    return { logs: pool.slice(offset, offset + limit), count: pool.length };
  });
  return { coder: { listAuditLogs } as unknown as CoderAdminClient, listAuditLogs };
}
const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;

describe("importCoderAudit", () => {
  it("가져오고, 다시 가져와도 늘지 않고, 행위자를 잇고, 포털 잡음(api_key)은 뺀다", async () => {
    const { importCoderAudit } = await import("@/lib/admin/coder-audit");
    const logs = [
      log({ id: id(1), time: "2026-10-01T04:35:20Z", resource_type: "workspace", action: "create", user: { id: ALICE, username: "alice-lab-local" }, additional_fields: { workspace_name: "CV" } }),
      log({ id: id(2), time: "2026-10-01T04:35:23Z", resource_type: "workspace_build", action: "start", user: { id: ALICE, username: "alice-lab-local" } }),
      log({ id: id(3), time: "2026-10-02T00:00:00Z", resource_type: "api_key", action: "login", user_agent: "node" }),
    ];
    const { coder } = fakeCoder(logs);
    expect(await importCoderAudit(coder)).toEqual({ fetched: 3, imported: 2 });
    expect(await importCoderAudit(coder)).toEqual({ fetched: 3, imported: 0 });
    expect(value("select count(*) from platform.audit_log;")).toBe("2");
    expect(value(`select count(*) from platform.audit_log where actor_user_id = '${U}' and detail->>'source' = 'coder';`)).toBe("2");
    // created_at 은 가져온 시각이 아니라 Coder 의 시각이다
    expect(value("select to_char(min(created_at) at time zone 'UTC', 'YYYY-MM-DD HH24:MI:SS') from platform.audit_log;")).toBe("2026-10-01 04:35:20");
  });

  it("두 번째부터는 마지막으로 가져온 날의 하루 전부터만 묻는다", async () => {
    const { importCoderAudit } = await import("@/lib/admin/coder-audit");
    const first = fakeCoder([log({ id: id(10), time: "2026-10-03T09:49:05Z" })]);
    await importCoderAudit(first.coder);
    expect(first.listAuditLogs.mock.calls[0][0].dateFrom).toBeNull(); // 처음에는 전부
    const second = fakeCoder([log({ id: id(10), time: "2026-10-03T09:49:05Z" }), log({ id: id(11), time: "2026-10-04T13:55:16Z" })]);
    expect(await importCoderAudit(second.coder)).toEqual({ fetched: 2, imported: 1 });
    expect(second.listAuditLogs.mock.calls[0][0].dateFrom).toBe("2026-10-02");
  });

  it("여러 쪽을 읽다 중간에 실패하면 아무것도 넣지 않는다(오래된 쪽이 영영 빠지지 않게)", async () => {
    const { importCoderAudit } = await import("@/lib/admin/coder-audit");
    const many = Array.from({ length: 250 }, (_, i) => log({ id: id(100 + i), time: new Date(Date.UTC(2026, 9, 1) + i * 60_000).toISOString() }));
    const { coder, listAuditLogs } = fakeCoder(many);
    const real = listAuditLogs.getMockImplementation()!;
    listAuditLogs.mockImplementation(async (o) => {
      if (o.offset > 0) throw new Error("coder down");
      return real(o);
    });
    await expect(importCoderAudit(coder)).rejects.toThrow("coder down");
    expect(value("select count(*) from platform.audit_log;")).toBe("0");
    listAuditLogs.mockImplementation(real);
    expect(await importCoderAudit(coder)).toEqual({ fetched: 250, imported: 250 });
  });

  it("유일 인덱스가 같은 Coder 로그를 막는다(가져오기가 동시에 돌아도 한 번만)", async () => {
    const { importCoderAudit } = await import("@/lib/admin/coder-audit");
    const { coder } = fakeCoder([log({ id: id(500) })]);
    const results = await Promise.all([importCoderAudit(coder), importCoderAudit(coder)]);
    expect(results.reduce((n, r) => n + r.imported, 0)).toBe(1);
    expect(value("select count(*) from platform.audit_log;")).toBe("1");
  });
});
