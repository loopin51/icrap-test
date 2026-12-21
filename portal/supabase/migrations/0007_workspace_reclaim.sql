-- 워크스페이스 회수 예고(2026-09-28). 관리자가 기한과 사유를 걸면 연구원 대시보드에 배너가 뜨고,
-- 연구원은 기한 안에 남길 것을 /shared/users/<이름> 으로 옮긴다. 기한이 지나면 관리자가 지운다
-- (자동 삭제 없음 — 이 리포에는 주기 작업이 없다).
-- ⚠️ 번호가 0007 인 이유: 병합 전인 feat/write-api 가 0006 을 쓴다(0003 이 둘인 전례를 되풀이하지 않는다).
-- 키는 Coder 워크스페이스 id 다. 워크스페이스는 Coder 에만 있고 포털 DB 에는 없으므로 FK 를 걸지 않는다.
-- 포털 밖(Coder UI)에서 지워지면 행이 남지만, 화면은 살아 있는 워크스페이스와만 맞춰 보여 준다.
create table if not exists platform.workspace_reclaim (
  workspace_id       uuid primary key,
  workspace_name     text not null,
  owner_name         text not null,
  deadline           timestamptz not null,
  reason             text not null check (length(reason) between 1 and 500),
  -- 예고한 관리자를 지워도 예고는 남아야 한다. 이메일은 그래서 따로 남긴다(감사 기록과 같은 이유).
  scheduled_by       uuid references auth.users(id) on delete set null,
  scheduled_by_email text not null,
  scheduled_at       timestamptz not null default now()
);

-- 정책 없음 → 직접 연결(postgres 롤) 전용. platform 스키마는 PostgREST 에 노출하지 않는다.
alter table platform.workspace_reclaim enable row level security;
