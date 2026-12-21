-- SP4 Phase A: 포털 최소 스키마. auth.users(GoTrue)를 신원 원천으로 재사용.
create schema if not exists platform;

create table if not exists platform.profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  role text not null default 'researcher' check (role in ('researcher','admin')),
  display_name text,
  created_at timestamptz not null default now()
);

create table if not exists platform.coder_identity (
  user_id uuid primary key references auth.users(id) on delete cascade,
  coder_user_id text not null,
  coder_username text not null,
  coder_token text not null,          -- 앱 레벨 봉인(seal) 후 저장
  created_at timestamptz not null default now()
);

alter table platform.profiles enable row level security;
alter table platform.coder_identity enable row level security;

-- profiles: 본인 행만 조회. 쓰기는 service_role(정책 없음 → 차단, service_role은 RLS 우회).
drop policy if exists profiles_select_own on platform.profiles;
create policy profiles_select_own on platform.profiles
  for select using (auth.uid() = user_id);

-- coder_identity: 사용자 직접 접근 불가(토큰 보관). service_role 전용(정책 없음).
-- 접근 경로: 포털은 이 platform 스키마를 PostgREST(supabase REST API)에 노출하지 않고,
-- 서버측에서 직접 Postgres 연결(PORTAL_DB_URL, postgres 롤)로만 접근한다 → 토큰 테이블이
-- 공개 REST 표면에 오르지 않는다. supabase 인증(GoTrue)만 supabase-js로 사용.
