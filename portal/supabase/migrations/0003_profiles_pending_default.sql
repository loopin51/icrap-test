-- 계정을 만드는 경로가 둘이 됐다(spec 2026-09-14-github-oauth §2.4).
--   ① 관리자 초대: lib/admin/invite.ts 가 status='active' 를 명시해 넣는다.
--   ② 자가 가입: GitHub OAuth 첫 로그인과, GoTrue 가 열어 둔 /auth/v1/signup 직접 호출.
--      이 경로의 프로필은 lib/admin/profiles.ts 의 ensureProfile 이 status 를 지정하지 않고
--      넣으므로, 이 기본값이 곧 "관리자 심사를 거치는가" 다.
-- 기본값 변경은 기존 행에 소급되지 않는다. 몇 번 적용해도 결과가 같다.
alter table platform.profiles alter column status set default 'pending';
