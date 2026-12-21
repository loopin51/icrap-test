import { describe, it, expect } from "vitest";
import { formatKstDateTime, formatKstDate, formatKstTime, formatKstMonthDayTime } from "@/lib/kst";

describe("KST 형식기", () => {
  it("UTC 를 KST(+9)로 옮기고 날짜 경계를 넘긴다", () => {
    expect(formatKstDateTime("2026-10-08T15:30:05Z")).toBe("2026-10-09 00:30");
    expect(formatKstDateTime("2026-10-08T15:30:05Z", { seconds: true })).toBe("2026-10-09 00:30:05");
    expect(formatKstDate("2026-12-31T16:00:00Z")).toBe("2027-01-01");
    expect(formatKstTime(new Date("2026-10-08T07:14:09Z"), { seconds: true })).toBe("16:14:09");
    expect(formatKstMonthDayTime(Date.parse("2026-10-08T07:14:00Z"))).toBe("10-08 16:14");
  });

  it("로케일 글자(오후·PM)를 쓰지 않는다 — 서버와 브라우저가 같은 글자를 내야 한다", () => {
    expect(formatKstDateTime("2026-10-08T07:14:00Z")).toBe("2026-10-08 16:14");
  });

  it("읽을 수 없는 값은 원문을 돌려준다", () => {
    expect(formatKstDateTime("nope")).toBe("nope");
    expect(formatKstDate("")).toBe("");
  });
});
