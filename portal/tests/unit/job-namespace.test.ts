import { describe, it, expect } from "vitest";
import { ADMIN_JOB_NAMESPACE, jobNamespaceFor } from "@/lib/jobs/job-namespace";

describe("jobNamespaceFor", () => {
  it("팀이 있으면 관리자여도 팀 큐다 — 관리자라고 admin 으로 새지 않는다", () => {
    expect(jobNamespaceFor("team-a", true)).toEqual({ namespace: "team-a", queue: "team" });
    expect(jobNamespaceFor("team-b", false)).toEqual({ namespace: "team-b", queue: "team" });
  });
  it("팀이 없는 관리자는 관리자 큐다", () => {
    expect(jobNamespaceFor(null, true)).toEqual({ namespace: ADMIN_JOB_NAMESPACE, queue: "admin" });
    expect(ADMIN_JOB_NAMESPACE).toBe("admin");
  });
  it("팀이 없는 연구원은 자리가 없다(null)", () => {
    expect(jobNamespaceFor(null, false)).toBeNull();
  });
  it("빈 문자열 팀은 팀이 없는 것으로 본다", () => {
    expect(jobNamespaceFor("", false)).toBeNull();
  });
});
