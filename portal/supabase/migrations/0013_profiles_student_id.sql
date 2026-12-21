-- 가입 신청 때 학번을 받는다. 관리자가 승인할 때 이름과 함께 본인을 확인하는 데 쓴다.
--   이메일 가입(/signup)은 신청 폼에서, GitHub 가입은 첫 로그인 뒤 /signup/details 에서 받는다.
-- 기존 행과 관리자 초대·씨앗 관리자는 학번이 없으므로 null 을 허용한다.
-- 형식 검증은 lib/signup.ts 의 validateIdentity 가 한다. 여기서는 길이만 막는다(화면을 거치지 않는 쓰기 대비).
-- 몇 번 적용해도 결과가 같다.
alter table platform.profiles add column if not exists student_id text;

do $$
begin
  -- 공유 인스턴스(access-platform)라 conname 만 보지 않고 테이블까지 함께 본다.
  if not exists (
    select 1 from pg_constraint
    where conname = 'profiles_student_id_len' and conrelid = 'platform.profiles'::regclass
  ) then
    alter table platform.profiles
      add constraint profiles_student_id_len check (student_id is null or char_length(student_id) between 1 and 20);
  end if;
end $$;
