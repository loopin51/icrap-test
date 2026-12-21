import { describe, it, expect } from "vitest";
import { statusActionFor } from "@/lib/admin/status-action";

describe("statusActionFor", () => {
  it("승인 대기는 '승인' → active — 예전 토글은 여기서 정지를 보냈다", () => {
    expect(statusActionFor("pending")).toEqual({ label: "승인", next: "active" });
  });
  it("정지는 '정지 해제' → active", () => {
    expect(statusActionFor("suspended")).toEqual({ label: "정지 해제", next: "active" });
  });
  it("활성은 '정지' → suspended", () => {
    expect(statusActionFor("active")).toEqual({ label: "정지", next: "suspended" });
  });
  it("프로필이 없으면 기존 동작대로 '정지' → suspended", () => {
    expect(statusActionFor(null)).toEqual({ label: "정지", next: "suspended" });
  });
});
