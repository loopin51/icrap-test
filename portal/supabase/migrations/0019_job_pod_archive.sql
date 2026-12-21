-- 0019_job_pod_archive.sql — 끝난 잡의 마지막 파드 기록(2026-10-20).
-- 끝난 잡의 파드는 쓰기 계층·emptyDir(/workspace)를 쥔 채 Job TTL(7일)까지 노드 루트 디스크에 남는다. 2026-10-20 worker-gpu-b 에서
-- 끝난 파드 108개가 1.3TB 를 쥐어 Longhorn 이 그 디스크를 DiskPressure 로 막았다. 포털 루프(lib/jobs/pod-gc.ts)가 끝나고 1시간 뒤
-- 파드를 지우고, 화면이 계속 실패 사유와 로그를 보이도록 지우기 전에 여기에 마지막 파드의 상태와 로그 꼬리를 옮겨 둔다.
-- 잡 상태의 원천은 여전히 k8s 다(Job 조건). 여기에는 지워진 파드가 말하던 끝난 사실만 둔다. 멱등이다.
-- ⚠️ 이미지(포털)보다 먼저 적용한다. 순서가 바뀌면 루프가 파드를 지우지 못하고(보관 실패) 끝난 잡의 로그 조회가 보관본을 찾지 못한다.

create table if not exists platform.job_pod_archive (
  -- Job 의 uid. 같은 이름의 잡을 다시 내도 섞이지 않는다.
  job_uid     text primary key,
  namespace   text not null,
  job_name    text not null,
  -- 마지막 파드의 metadata(name·uid·creationTimestamp)와 status(phase·컨테이너 종료 상태). lib/jobs/types.ts 의 RawPod 모양이다.
  pod         jsonb not null,
  -- 컨테이너 이름 → { lines: string[], truncated: boolean } 또는 null(읽지 못함).
  logs        jsonb not null default '{}'::jsonb,
  archived_at timestamptz not null default now()
);

-- Job TTL(7일)이 지나 잡이 사라진 뒤의 행은 루프가 지운다.
create index if not exists job_pod_archive_archived_at on platform.job_pod_archive (archived_at);

alter table platform.job_pod_archive enable row level security;
