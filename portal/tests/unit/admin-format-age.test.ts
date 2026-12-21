import { describe, it, expect } from "vitest";
import { formatAge } from "@/lib/admin/format";

const now = new Date("2026-12-03T12:00:00Z");
describe("formatAge", () => {
  it("일·시간·분으로 줄인다", () => {
    expect(formatAge("2026-11-30T12:00:00Z", now)).toBe("3일");
    expect(formatAge("2026-12-03T07:00:00Z", now)).toBe("5시간");
    expect(formatAge("2026-12-03T11:48:00Z", now)).toBe("12분");
    expect(formatAge("2026-12-03T11:59:30Z", now)).toBe("1분 미만");
  });
  it("모르면 — 다", () => {
    expect(formatAge(null, now)).toBe("—");
    expect(formatAge("not-a-date", now)).toBe("—");
  });
});
