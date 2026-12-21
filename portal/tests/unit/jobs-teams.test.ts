import { describe, it, expect, vi, beforeEach } from "vitest";

const query = vi.fn(async (_sql: string, _params?: unknown[]) => ({ rows: [] as any[] }));
vi.mock("@/lib/db", () => ({ getPool: () => ({ query }) }));
const withAudit = vi.fn(async (_e: unknown, fn: () => Promise<unknown>) => fn());
vi.mock("@/lib/admin/audit", () => ({ withAudit: (e: unknown, fn: () => Promise<unknown>) => withAudit(e, fn) }));

import { getTeam, assignTeam } from "@/lib/jobs/teams";

beforeEach(() => { query.mockClear(); query.mockResolvedValue({ rows: [] }); withAudit.mockClear(); });

describe("getTeam", () => {
  it("배정이 없으면 null", async () => {
    expect(await getTeam("u1")).toBeNull();
  });
  it("배정이 있으면 팀 이름", async () => {
    query.mockResolvedValueOnce({ rows: [{ team: "team-a" }] });
    expect(await getTeam("u1")).toBe("team-a");
    expect(query.mock.calls[0][1]).toEqual(["u1"]);
  });
});

describe("assignTeam", () => {
  it("감사 기록 안에서 upsert 한다", async () => {
    await assignTeam("admin-1", "admin@lab.local", "u1", "team-b");
    expect(withAudit).toHaveBeenCalledTimes(1);
    expect(withAudit.mock.calls[0][0]).toMatchObject({
      actorUserId: "admin-1", action: "assign_team", targetType: "user", targetId: "u1",
      detail: { team: "team-b", actorEmail: "admin@lab.local" },
    });
    expect(query.mock.calls[0][0]).toContain("on conflict (user_id) do update");
    expect(query.mock.calls[0][1]).toEqual(["u1", "team-b", "admin-1"]);
  });
  it("null 이면 배정을 지운다", async () => {
    await assignTeam("admin-1", "admin@lab.local", "u1", null);
    expect(query.mock.calls[0][0]).toContain("delete from platform.team_membership");
    expect(query.mock.calls[0][1]).toEqual(["u1"]);
  });
});
