import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

function sql(file: string): string {
  return readFileSync(path.resolve(__dirname, `../../supabase/migrations/${file}`), "utf8");
}

export function testDb(name: string, port: number) {
  const psql = (input: string): void => {
    execSync(`docker exec -i ${name} psql -U postgres -v ON_ERROR_STOP=1`, { input, stdio: ["pipe", "ignore", "inherit"] });
  };
  const value = (q: string): string =>
    execSync(`docker exec -i ${name} psql -U postgres -tA`, { input: q }).toString().trim();
  return {
    psql,
    value,
    start(): void {
      execSync(`docker rm -f -v ${name} 2>/dev/null || true`, { stdio: "ignore" });
      execSync(`docker run -d --name ${name} -p 127.0.0.1:${port}:5432 -e POSTGRES_PASSWORD=pw postgres:16`, { stdio: "ignore" });
      // -h 127.0.0.1(TCP) 필수: 이미지가 초기화 중 띄우는 임시 서버는 소켓만 열고 곧 내려간다. 소켓으로 재면 그 서버를
      // 준비됨으로 보고, 재시작하는 틈에 psql 이 연결 실패(exit 2)한다(느린 CI 러너에서 실측).
      execSync(`for i in $(seq 1 30); do docker exec ${name} pg_isready -h 127.0.0.1 -U postgres && break; sleep 1; done`);
      psql(
        "create schema if not exists auth; create table if not exists auth.users(id uuid primary key, email text); " +
          "create or replace function auth.uid() returns uuid language sql stable as $fn$ select null::uuid $fn$;",
      );
      psql(sql("0001_platform_schema.sql"));
      psql(sql("0002_admin_schema.sql"));
      process.env.PORTAL_DB_URL = `postgres://postgres:pw@127.0.0.1:${port}/postgres`;
    },
    async stop(): Promise<void> {
      const { getPool } = await import("@/lib/db");
      await getPool().end();
      execSync(`docker rm -f -v ${name}`, { stdio: "ignore" });
    },
  };
}
