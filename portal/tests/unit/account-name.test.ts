import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { testDb } from "../helpers/test-db";
import { validateDisplayName, validateIdentity } from "@/lib/signup";

const db = testDb("portal-account-name-test", 55461);
const ME = "11111111-1111-4111-8111-111111111111";

describe("validateDisplayName", () => {
  it("빈 값·60자 초과·제어 문자·방향 뒤집기 문자를 거절한다", () => {
    expect(validateDisplayName("홍길동")).toBeNull();
    expect(validateDisplayName("가".repeat(60))).toBeNull();
    expect(validateDisplayName("")).not.toBeNull();
    expect(validateDisplayName("가".repeat(61))).not.toBeNull();
    for (const bad of ["홍\n길동", "a\u0000", "‮동길홍", "x⁦y", "tab\there", "del\u007f"]) {
      expect(validateDisplayName(bad), JSON.stringify(bad)).toBe("이름에 쓸 수 없는 문자가 들어 있습니다.");
    }
  });
  it("가입 검증도 같은 기준을 쓴다", () => {
    expect(validateIdentity({ displayName: "‮관리자", studentId: "20261234" })).toBe("이름에 쓸 수 없는 문자가 들어 있습니다.");
    expect(validateIdentity({ displayName: "", studentId: "20261234" })).toContain("관리자가 승인할 때");
  });
});

describe("changeOwnDisplayName (실제 postgres)", () => {
  beforeAll(() => {
    db.start();
    db.psql(`insert into auth.users(id, email) values ('${ME}','me@lab.kr');
             insert into platform.profiles(user_id, role, display_name, status) values ('${ME}','researcher',null,'active');`);
  }, 180_000);
  afterAll(() => db.stop());
  beforeEach(() => db.psql(`delete from platform.audit_log; update platform.profiles set display_name = null where user_id = '${ME}';`));

  it("앞뒤 공백을 지우고 저장하며, 이전·새 이름을 감사에 남긴다", async () => {
    const { changeOwnDisplayName } = await import("@/lib/account-name");
    expect(await changeOwnDisplayName(ME, "me@lab.kr", "  김연구  ")).toEqual({ ok: true, changed: true, name: "김연구" });
    expect(db.value(`select display_name from platform.profiles where user_id='${ME}'`)).toBe("김연구");
    expect(db.value(`select action || '|' || ((detail->>'from') is null)::text || '|' || (detail->>'to') || '|' || actor_user_id from platform.audit_log`)).toBe(`change_display_name|true|김연구|${ME}`);

    await changeOwnDisplayName(ME, "me@lab.kr", "박연구");
    expect(db.value(`select detail->>'from' from platform.audit_log order by id desc limit 1`)).toBe("김연구");
  });

  it("같은 이름이면 쓰지도 기록하지도 않는다", async () => {
    const { changeOwnDisplayName } = await import("@/lib/account-name");
    await changeOwnDisplayName(ME, "me@lab.kr", "김연구");
    expect(await changeOwnDisplayName(ME, "me@lab.kr", "김연구 ")).toEqual({ ok: true, changed: false, name: "김연구" });
    expect(db.value(`select count(*) from platform.audit_log`)).toBe("1");
  });

  it("검증에 걸리면 DB 를 건드리지 않는다, 프로필이 없으면 오류", async () => {
    const { changeOwnDisplayName } = await import("@/lib/account-name");
    expect(await changeOwnDisplayName(ME, "me@lab.kr", "   ")).toMatchObject({ ok: false });
    expect(db.value(`select count(*) from platform.audit_log`)).toBe("0");
    expect(await changeOwnDisplayName("22222222-2222-4222-8222-222222222222", "x@lab.kr", "누구")).toMatchObject({ ok: false });
  });
});
