-- Kueue 잡 UI: 사람 → 팀 배정. 한 사람은 한 팀에만 속한다(PK = user_id).
-- team 에 CHECK 를 걸지 않는다. 팀 목록의 원천은 k8s 네임스페이스 라벨
-- lab.namespace/purpose=batch-team 이고 포털이 배정할 때 대조한다 — 팀을 추가할 때
-- 마이그레이션까지 고쳐야 하는 이중 원천을 피한다(spec §3.1).
create table if not exists platform.team_membership (
  user_id     uuid primary key references auth.users(id) on delete cascade,
  team        text not null,
  -- 배정한 관리자를 지워도 배정 자체는 남아야 한다.
  assigned_by uuid references auth.users(id) on delete set null,
  assigned_at timestamptz not null default now()
);

-- 정책 없음 → 직접 연결(postgres 롤) 전용. platform 스키마는 PostgREST 에 노출하지 않는다.
alter table platform.team_membership enable row level security;
