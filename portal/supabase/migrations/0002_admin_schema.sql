-- 조각 B: 계정 상태·만료·감사 기록.
-- status 기본값이 'active' 인 이유: 지금 계정을 만드는 유일한 경로가 관리자의 초대다.
-- 나중에 OAuth 자가 가입 경로가 생기면 그 경로에서만 'pending' 을 명시해 넣는다.
alter table platform.profiles
  add column if not exists status text not null default 'active',
  add column if not exists expires_at timestamptz;

-- F14: 이 supabase-db 는 형제 프로젝트 access-platform 과 공유하는 인스턴스다. conname 만
-- 보면 다른 테이블에 이미 같은 이름의 제약이 있을 때 이 CHECK 가 조용히 안 붙는다 —
-- conrelid 로 테이블까지 함께 확인해야 한다.
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'profiles_status_check' and conrelid = 'platform.profiles'::regclass
  ) then
    alter table platform.profiles
      add constraint profiles_status_check check (status in ('pending','active','suspended'));
  end if;
end $$;

-- 백필: 이미 쓰고 있는 사람들이므로 researcher + active.
-- 하지 않으면 첫 배포 직후 관리자 화면에 아무도 보이지 않는다.
insert into platform.profiles (user_id, role, status)
select u.id, 'researcher', 'active' from auth.users u
on conflict (user_id) do nothing;

-- 감사 기록. 덧붙이기 전용이다 — 실패한 동작은 기존 행을 고치지 않고 별도 행으로 남긴다.
create table if not exists platform.audit_log (
  id bigserial primary key,
  actor_user_id uuid references auth.users(id) on delete set null,
  action text not null,
  target_type text not null,
  target_id text not null,
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists audit_log_created_idx on platform.audit_log (created_at desc);

-- platform 스키마의 다른 테이블과 같다: PostgREST 에 노출하지 않고 포털이 직접 연결로만 읽고 쓴다.
alter table platform.audit_log enable row level security;
