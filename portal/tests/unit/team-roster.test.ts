import { describe, it, expect, vi, beforeEach } from "vitest";

const query = vi.fn();
vi.mock("@/lib/db", () => ({ getPool: () => ({ query }) }));
const jobsCfg = vi.fn();
const client = { getJson: vi.fn(), patchJson: vi.fn() };
vi.mock("@/lib/k8s/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/k8s/client")>()),
  jobsClusterConfig: () => jobsCfg(),
  makeK8sClient: () => client,
}));

import { planRosterPatch, syncTeamRoster, syncTeamRosterQuietly, loadDesiredRoster, ROSTER_PATH } from "@/lib/jobs/team-roster";

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("planRosterPatch", () => {
  it("같으면 null — 쓰기를 하지 않는다", () => {
    expect(planRosterPatch({ a: "team-a" }, { a: "team-a" })).toBeNull();
  });
  it("추가·변경은 값으로, 명부에서 빠진 사람은 null(키 삭제)로 담는다", () => {
    expect(planRosterPatch({ a: "team-a", gone: "team-b" }, { a: "team-b", b: "team-a" }))
      .toEqual({ a: "team-b", b: "team-a", gone: null });
  });
  it("빈 ConfigMap 에서 시작해도 된다", () => {
    expect(planRosterPatch({}, { a: "team-a" })).toEqual({ a: "team-a" });
  });
});

describe("syncTeamRoster", () => {
  it("다르면 바뀐 키만 merge patch 로 보낸다", async () => {
    client.getJson.mockResolvedValue({ data: { a: "team-a", gone: "team-b" } });
    const out = await syncTeamRoster(client, { a: "team-a", b: "team-b" });
    expect(client.patchJson).toHaveBeenCalledWith(ROSTER_PATH, { data: { b: "team-b", gone: null } });
    expect(out).toEqual({ changed: 2 });
  });
  it("data 가 없는 ConfigMap(Terraform 이 막 만든 것)도 다룬다", async () => {
    client.getJson.mockResolvedValue({});
    await syncTeamRoster(client, { a: "team-a" });
    expect(client.patchJson).toHaveBeenCalledWith(ROSTER_PATH, { data: { a: "team-a" } });
  });
  it("같으면 PATCH 를 보내지 않는다", async () => {
    client.getJson.mockResolvedValue({ data: { a: "team-a" } });
    expect(await syncTeamRoster(client, { a: "team-a" })).toEqual({ changed: 0 });
    expect(client.patchJson).not.toHaveBeenCalled();
  });
});

describe("loadDesiredRoster", () => {
  it("Coder 사용자 id → 팀 으로 만든다", async () => {
    query.mockResolvedValue({ rows: [{ coder_user_id: "c1", team: "team-a" }, { coder_user_id: "c2", team: "team-b" }] });
    expect(await loadDesiredRoster()).toEqual({ c1: "team-a", c2: "team-b" });
    // Coder 계정이 없는 사람은 SQL 에서 걸러진다(키가 될 id 가 없다).
    expect(String(query.mock.calls[0][0])).toContain("coder_user_id is not null");
  });
});

describe("loadDesiredRoster — 팀 없는 관리자", () => {
  it("팀이 없는 관리자를 관리자 ns 로 넣고, 팀이 있는 사람(관리자 포함)은 팀 값이다", async () => {
    query.mockResolvedValue({ rows: [{ coder_user_id: "c1", team: "team-a" }, { coder_user_id: "c9", team: "admin" }] });
    expect(await loadDesiredRoster()).toEqual({ c1: "team-a", c9: "admin" });
    const sql = String(query.mock.calls[0][0]);
    // 팀이 우선이고(coalesce 첫 인자), 팀이 없을 때만 관리자 ns 다. 연구원은 팀이 없으면 빠진다.
    expect(sql).toMatch(/coalesce\(\s*tm\.team\s*,\s*\$1\s*\)/);
    expect(sql).toContain("p.role = 'admin'");
    expect(sql).toContain("coder_user_id is not null");
    expect(query.mock.calls[0][1]).toEqual(["admin"]);
  });
});

describe("syncTeamRosterQuietly", () => {
  it("잡 토큰이 없으면 던지지 않고 이유를 준다", async () => {
    jobsCfg.mockReturnValue(null);
    expect(await syncTeamRosterQuietly()).toEqual({ ok: false, reason: "jobs_token_missing" });
    expect(client.getJson).not.toHaveBeenCalled();
  });
  it("k8s 가 실패해도 던지지 않는다 — 배정·생성을 막으면 안 된다", async () => {
    jobsCfg.mockReturnValue({ apiUrl: "https://k8s.test:6443", token: "t", caCert: "c" });
    query.mockResolvedValue({ rows: [] });
    client.getJson.mockRejectedValue(new Error("forbidden"));
    expect(await syncTeamRosterQuietly()).toEqual({ ok: false, reason: "forbidden" });
  });
  it("성공하면 바뀐 개수를 준다", async () => {
    jobsCfg.mockReturnValue({ apiUrl: "https://k8s.test:6443", token: "t", caCert: "c" });
    query.mockResolvedValue({ rows: [{ coder_user_id: "c1", team: "team-a" }] });
    client.getJson.mockResolvedValue({ data: {} });
    expect(await syncTeamRosterQuietly()).toEqual({ ok: true, changed: 1 });
  });
});
