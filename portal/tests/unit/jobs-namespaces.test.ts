import { describe, it, expect, vi } from "vitest";
import { listJobNamespaces, listTeamNamespaces } from "@/lib/jobs/namespaces";

describe("listTeamNamespaces", () => {
  it("batch-team 라벨 셀렉터로 조회하고 이름을 정렬해 준다", async () => {
    const getJson = vi.fn(async (_path: string) => ({ items: [{ metadata: { name: "team-b" } }, { metadata: { name: "team-a" } }, { metadata: {} }] }));
    expect(await listTeamNamespaces({ getJson: getJson as never })).toEqual(["team-a", "team-b"]);
    expect(getJson.mock.calls[0][0]).toBe("/api/v1/namespaces?labelSelector=lab.namespace%2Fpurpose%3Dbatch-team");
  });
  it("조회 실패는 삼키지 않는다 — 호출자가 판정을 닫는 쪽으로 넘어져야 한다", async () => {
    const getJson = vi.fn(async () => { throw new Error("401"); });
    await expect(listTeamNamespaces({ getJson: getJson as never })).rejects.toThrow("401");
  });
});

describe("listJobNamespaces", () => {
  it("팀과 관리자 ns 를 set 셀렉터 한 번으로 조회하고 정렬한다", async () => {
    const getJson = vi.fn(async (_path: string) => ({ items: [{ metadata: { name: "team-a" } }, { metadata: { name: "admin" } }] }));
    expect(await listJobNamespaces({ getJson: getJson as never })).toEqual(["admin", "team-a"]);
    expect(getJson).toHaveBeenCalledTimes(1);
    expect(decodeURIComponent(getJson.mock.calls[0][0].split("labelSelector=")[1])).toBe("lab.namespace/purpose in (batch-team,batch-admin)");
  });
  it("조회 실패는 삼키지 않는다", async () => {
    const getJson = vi.fn(async (_path: string) => { throw new Error("401"); });
    await expect(listJobNamespaces({ getJson: getJson as never })).rejects.toThrow("401");
  });
});
