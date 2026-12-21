import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { testDb } from "../helpers/test-db";
import { validateStudentId, validateIdentity } from "@/lib/signup";

const db = testDb("portal-account-student-id-test", 55462);
const ME = "11111111-1111-4111-8111-111111111111";

describe("validateStudentId", () => {
  it("빈 값과 형식에 맞지 않는 값을 거절한다", () => {
    expect(validateStudentId("20261234")).toBeNull();
    expect(validateStudentId("AB-1234")).toBeNull();
    expect(validateStudentId("1".repeat(20))).toBeNull();
    expect(validateStudentId("")).toContain("관리자가 승인할 때");
    for (const bad of ["123", "1".repeat(21), "2026 1234", "2026_1234", "２０２６１２３４", "2026\n1234"]) {
      expect(validateStudentId(bad), JSON.stringify(bad)).toBe("학번은 숫자·영문·하이픈으로 4~20자여야 합니다.");
    }
  });
  it("가입 검증도 같은 기준을 쓴다", () => {
    expect(validateIdentity({ displayName: "홍길동", studentId: "12" })).toBe("학번은 숫자·영문·하이픈으로 4~20자여야 합니다.");
    expect(validateIdentity({ displayName: "홍길동", studentId: "20261234" })).toBeNull();
  });
});

describe("changeOwnStudentId (실제 postgres)", () => {
  beforeAll(() => {
    db.start();
    db.psql(readFileSync(path.resolve(__dirname, "../../supabase/migrations/0013_profiles_student_id.sql"), "utf8"));
    db.psql(`insert into auth.users(id, email) values ('${ME}','me@lab.kr');
             insert into platform.profiles(user_id, role, display_name, status) values ('${ME}','researcher','김연구','active');`);
  }, 180_000);
  afterAll(() => db.stop());
  beforeEach(() => db.psql(`delete from platform.audit_log; update platform.profiles set student_id = null where user_id = '${ME}';`));

  it("앞뒤 공백을 지우고 저장하며, 이전·새 학번을 감사에 남긴다", async () => {
    const { changeOwnStudentId } = await import("@/lib/account-student-id");
    expect(await changeOwnStudentId(ME, "me@lab.kr", "  20261234  ")).toEqual({ ok: true, changed: true, studentId: "20261234" });
    expect(db.value(`select student_id from platform.profiles where user_id='${ME}'`)).toBe("20261234");
    expect(db.value(`select action || '|' || ((detail->>'from') is null)::text || '|' || (detail->>'to') || '|' || actor_user_id from platform.audit_log`)).toBe(`change_student_id|true|20261234|${ME}`);

    await changeOwnStudentId(ME, "me@lab.kr", "20269999");
    expect(db.value(`select detail->>'from' from platform.audit_log order by id desc limit 1`)).toBe("20261234");
  });

  it("같은 학번이면 쓰지도 기록하지도 않는다", async () => {
    const { changeOwnStudentId } = await import("@/lib/account-student-id");
    await changeOwnStudentId(ME, "me@lab.kr", "20261234");
    expect(await changeOwnStudentId(ME, "me@lab.kr", "20261234 ")).toEqual({ ok: true, changed: false, studentId: "20261234" });
    expect(db.value(`select count(*) from platform.audit_log`)).toBe("1");
  });

  it("검증에 걸리면 DB 를 건드리지 않는다, 프로필이 없으면 오류", async () => {
    const { changeOwnStudentId } = await import("@/lib/account-student-id");
    expect(await changeOwnStudentId(ME, "me@lab.kr", "   ")).toMatchObject({ ok: false });
    expect(await changeOwnStudentId(ME, "me@lab.kr", "12")).toMatchObject({ ok: false });
    expect(db.value(`select count(*) from platform.audit_log`)).toBe("0");
    expect(db.value(`select coalesce(student_id,'null') from platform.profiles where user_id='${ME}'`)).toBe("null");
    expect(await changeOwnStudentId("22222222-2222-4222-8222-222222222222", "x@lab.kr", "20261234")).toMatchObject({ ok: false });
  });
});
