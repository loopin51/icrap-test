import { describe, it, expect } from "vitest";
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

// 임시 postgres 컨테이너에 마이그레이션을 적용하고 스키마를 검증한다.
// auth.users를 스텁으로 만든 뒤 platform 스키마 SQL을 적용.
const SQL = readFileSync(path.resolve(__dirname, "../../supabase/migrations/0001_platform_schema.sql"), "utf8");
const SQL_0002 = readFileSync(path.resolve(__dirname, "../../supabase/migrations/0002_admin_schema.sql"), "utf8");
const SQL_0003 = readFileSync(path.resolve(__dirname, "../../supabase/migrations/0004_team_membership.sql"), "utf8");
const SQL_0003_PATH = path.resolve(__dirname, "../../supabase/migrations/0003_profiles_pending_default.sql");

// 0002 를 검증하는 여러 테스트가 "auth 스텁 만들기 + 0001 적용" 을 반복하므로 헬퍼로 뽑는다.
// -v 필수: postgres 이미지가 VOLUME /var/lib/postgresql/data 를 선언하므로 컨테이너마다
// 익명 볼륨(~39MB)이 생긴다. -v 없이 rm 하면 볼륨이 고아로 남아 npm test 마다 영구 누적된다.
function withFreshContainer(name: string, run: () => void): void {
  execSync(`docker rm -f -v ${name} 2>/dev/null || true`, { stdio: "ignore" });
  execSync(`docker run -d --name ${name} -e POSTGRES_PASSWORD=pw postgres:16`, { stdio: "ignore" });
  try {
    // -h 127.0.0.1(TCP) 필수: 이미지가 초기화 중 띄우는 임시 서버는 소켓만 열고 곧 내려간다. 소켓으로 재면 그 서버를
    // 준비됨으로 보고, 재시작하는 틈에 psql 이 연결 실패(exit 2)한다(느린 CI 러너에서 실측).
    execSync(`for i in $(seq 1 30); do docker exec ${name} pg_isready -h 127.0.0.1 -U postgres && break; sleep 1; done`);
    run();
  } finally {
    execSync(`docker rm -f -v ${name}`, { stdio: "ignore" });
  }
}

function psql(name: string, input: string): void {
  execSync(`docker exec -i ${name} psql -U postgres -v ON_ERROR_STOP=1`, { input, stdio: ["pipe", "ignore", "inherit"] });
}

function psqlValue(name: string, sql: string): string {
  return execSync(`docker exec -i ${name} psql -U postgres -tAc "${sql}"`).toString().trim();
}

// F14: CHECK 제약이 실제로 이 테이블에 붙었는지는 잘못된 값을 넣어봐야 안다 — conname 만
// 보는 멱등 가드는 이름이 겹치는 다른 테이블의 제약이 있으면 조용히 안 붙일 수 있었다.
function psqlFails(name: string, sql: string): boolean {
  try {
    execSync(`docker exec -i ${name} psql -U postgres -v ON_ERROR_STOP=1 -c "${sql}"`, { stdio: "ignore" });
    return false;
  } catch {
    return true;
  }
}

const AUTH_STUB =
  "create schema if not exists auth; " +
  "create table if not exists auth.users(id uuid primary key, email text); " +
  // 실제 supabase에는 존재, plain postgres엔 없음 → RLS policy 생성에 필요
  "create or replace function auth.uid() returns uuid language sql stable as $fn$ select null::uuid $fn$;";

describe("0001_platform_schema", () => {
  it("creates platform tables under an ephemeral postgres", () => {
    const name = "portal-mig-test";
    withFreshContainer(name, () => {
      psql(name, AUTH_STUB);
      // 대상 마이그레이션 적용 + 멱등성(2회)
      for (let i = 0; i < 2; i++) psql(name, SQL);
      const out = psqlValue(
        name,
        "select count(*) from information_schema.tables where table_schema='platform' and table_name in ('profiles','coder_identity');",
      );
      expect(out).toBe("2");
    });
  }, 120_000);
});

describe("0002_admin_schema", () => {
  const USER1 = "11111111-1111-1111-1111-111111111111"; // 백필 대상: 프로필이 없던 사용자
  const USER2 = "22222222-2222-2222-2222-222222222222"; // 백필 대상: 프로필이 없던 사용자

  it("adds status/expires_at, backfills profiles, creates audit_log", () => {
    const name = "portal-mig-test-0002";
    withFreshContainer(name, () => {
      // 백필 대상: 0001 적용 전에 이미 존재하던 사용자 2명
      psql(name, AUTH_STUB + `insert into auth.users(id) values ('${USER1}'), ('${USER2}');`);
      psql(name, SQL);
      // 멱등성: 0002 도 두 번 적용한다
      for (let i = 0; i < 2; i++) psql(name, SQL_0002);

      const backfilled = psqlValue(name, "select count(*) from platform.profiles where role='researcher' and status='active';");
      expect(backfilled).toBe("2");
      const cols = psqlValue(
        name,
        "select count(*) from information_schema.columns where table_schema='platform' and table_name='profiles' and column_name in ('status','expires_at');",
      );
      expect(cols).toBe("2");
      const audit = psqlValue(name, "select count(*) from information_schema.tables where table_schema='platform' and table_name='audit_log';");
      expect(audit).toBe("1");
    });
  }, 120_000);

  // F13: 백필이 "행이 없을 때만" 인지가 정작 중요한데 이전엔 안 걸려 있었다 — 백필이
  // 무조건 덮어쓴다면 이미 admin 이던 사용자가 researcher/active 로 강등되는 회귀가 생긴다.
  it("F13: 0002 적용 전부터 admin 이던 프로필은 백필로 덮이지 않고 admin 으로 남는다", () => {
    const name = "portal-mig-test-0002-f13";
    withFreshContainer(name, () => {
      psql(name, AUTH_STUB + `insert into auth.users(id) values ('${USER1}'), ('${USER2}');`);
      psql(name, SQL);
      // 0002 가 붙기 전부터 이미 admin 인 프로필이 하나 있다고 가정한다.
      psql(name, `insert into platform.profiles (user_id, role) values ('${USER1}', 'admin');`);
      for (let i = 0; i < 2; i++) psql(name, SQL_0002);

      // 프로필이 없던 USER2 만 backfill 로 researcher/active 가 된다.
      const backfilled = psqlValue(name, "select count(*) from platform.profiles where role='researcher' and status='active';");
      expect(backfilled).toBe("1");
      // 이미 admin 이던 USER1 은 여전히 admin/active 다 — researcher 로 강등되지 않았다.
      const keptAdmin = psqlValue(name, `select role, status from platform.profiles where user_id='${USER1}';`);
      expect(keptAdmin).toBe("admin|active");
    });
  }, 120_000);

  // F14: 이 supabase-db 는 형제 프로젝트 access-platform 과 공유하는 인스턴스다. conname 만
  // 보는 멱등 가드는 다른 테이블에 이미 같은 이름의 제약이 있으면 CHECK 를 조용히 안 붙인다
  // — 이름이 겹치는 시나리오를 직접 재현해, 그래도 platform.profiles 에 붙는지 확인한다.
  it("F14: 다른 테이블에 동명 제약이 있어도 profiles_status_check 는 platform.profiles 에 붙는다", () => {
    const name = "portal-mig-test-0002-f14";
    withFreshContainer(name, () => {
      psql(name, AUTH_STUB + `insert into auth.users(id) values ('${USER1}');`);
      // 이름이 겹치는 시나리오를 재현한다: 다른 스키마의 다른 테이블에 먼저
      // "profiles_status_check" 라는 이름의 제약을 만들어 둔다(access-platform 이 우연히
      // 같은 이름을 먼저 쓴 상황과 동일하다). conrelid 로 테이블까지 확인하지 않으면
      // 이 존재만으로 0002 의 idempotency 가드가 통과해 CHECK 를 안 붙인다.
      psql(
        name,
        "create schema if not exists other; " +
          "create table other.decoy (status text); " +
          "alter table other.decoy add constraint profiles_status_check check (status is not null);",
      );
      psql(name, SQL);
      for (let i = 0; i < 2; i++) psql(name, SQL_0002);

      const rejected = psqlFails(name, `update platform.profiles set status='bogus' where user_id='${USER1}';`);
      expect(rejected).toBe(true);
    });
  }, 120_000);
});

// ⚠️ 두 브랜치가 독립적으로 "0003" 을 붙였다(team_membership 은 master, profiles_pending_default
// 는 feat-oauth). 이 리포는 마이그레이션을 자동 러너로 순서대로 적용하지 않고 운영자가 psql 로
// 하나씩 직접 적용하므로(README-admin.md 참고) 번호가 겹쳐도 기능상 충돌은 없다 — 두 파일이
// 건드리는 테이블도 다르다(team_membership vs profiles.status 기본값). 병합 시 파일명을 그대로
// 유지했다(둘 다 이미 라이브에 적용됨, 리네임은 문서 갱신 비용만 키운다).
describe("0004_team_membership", () => {
  const USER1 = "11111111-1111-1111-1111-111111111111";
  const ADMIN = "33333333-3333-3333-3333-333333333333";

  it("팀 소속 테이블을 만들고, 한 사람은 한 팀에만 속하며, 사용자 삭제 시 함께 지워진다", () => {
    const name = "portal-mig-test-0003";
    withFreshContainer(name, () => {
      psql(name, AUTH_STUB + `insert into auth.users(id) values ('${USER1}'), ('${ADMIN}');`);
      psql(name, SQL);
      psql(name, SQL_0002);
      for (let i = 0; i < 2; i++) psql(name, SQL_0003);

      psql(name, `insert into platform.team_membership (user_id, team, assigned_by) values ('${USER1}', 'team-a', '${ADMIN}');`);
      // PK 가 user_id 라 두 번째 팀 행은 거부돼야 한다.
      expect(psqlFails(name, `insert into platform.team_membership (user_id, team) values ('${USER1}', 'team-b');`)).toBe(true);

      // 배정한 관리자가 지워져도 배정은 남는다(assigned_by 만 null).
      psql(name, `delete from auth.users where id = '${ADMIN}';`);
      expect(psqlValue(name, `select team || '|' || coalesce(assigned_by::text, 'null') from platform.team_membership where user_id='${USER1}';`)).toBe("team-a|null");

      psql(name, `delete from auth.users where id = '${USER1}';`);
      expect(psqlValue(name, "select count(*) from platform.team_membership;")).toBe("0");
    });
  }, 120_000);
});

describe("0003_profiles_pending_default", () => {
  const OLD = "33333333-3333-3333-3333-333333333333";      // 0003 전부터 active 이던 사용자
  const SELF = "44444444-4444-4444-4444-444444444444";     // 0003 후 status 없이 들어온 자가 가입
  const INVITED = "55555555-5555-5555-5555-555555555555";  // 0003 후 active 를 명시한 초대

  it("status 기본값을 pending 으로 바꾸고, 기존 행과 명시적 active 는 건드리지 않는다", () => {
    const SQL_0003_PENDING_DEFAULT = readFileSync(SQL_0003_PATH, "utf8");
    const name = "portal-mig-test-0003-pending";
    withFreshContainer(name, () => {
      psql(name, AUTH_STUB + `insert into auth.users(id) values ('${OLD}'), ('${SELF}'), ('${INVITED}');`);
      psql(name, SQL);
      psql(name, SQL_0002);
      // 0002 백필이 세 명 모두 active 로 만든다. SELF/INVITED 는 0003 이후에 생긴 계정을 흉내내야
      // 하므로 프로필을 지운다.
      psql(name, `delete from platform.profiles where user_id in ('${SELF}', '${INVITED}');`);
      // 멱등성: 두 번 적용한다
      for (let i = 0; i < 2; i++) psql(name, SQL_0003_PENDING_DEFAULT);

      psql(name, `insert into platform.profiles (user_id) values ('${SELF}');`);
      psql(name, `insert into platform.profiles (user_id, role, status) values ('${INVITED}', 'researcher', 'active');`);

      expect(psqlValue(name, `select status from platform.profiles where user_id='${OLD}';`)).toBe("active");
      expect(psqlValue(name, `select status from platform.profiles where user_id='${SELF}';`)).toBe("pending");
      expect(psqlValue(name, `select status from platform.profiles where user_id='${INVITED}';`)).toBe("active");
    });
  }, 120_000);
});
