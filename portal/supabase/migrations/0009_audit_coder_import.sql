-- 감사 기록 전범위 확대(2026-10-04). Coder 자체 감사 로그를 platform.audit_log 로 가져온다(lib/admin/coder-audit.ts).
-- 가져온 행은 detail.coderAuditId 를 가진다. 같은 Coder 로그를 두 번 가져오지 않도록 그 값에 유일 인덱스를 둔다 —
-- 가져오기는 날짜 단위로 겹쳐 읽으므로(Coder 검색어가 날짜만 받는다) 이 인덱스가 중복 방지의 전부다.
create unique index if not exists audit_log_coder_audit_id
  on platform.audit_log ((detail->>'coderAuditId'))
  where detail ? 'coderAuditId';

-- 기록 화면이 시각 순(created_at desc, id desc)으로 정렬하고 그 둘을 커서로 쓴다. 가져온 행은 created_at 이 Coder 시각이라
-- id 순서와 다르다.
create index if not exists audit_log_created_id_idx on platform.audit_log (created_at desc, id desc);
