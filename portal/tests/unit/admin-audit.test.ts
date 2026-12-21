import { describe, it, expect, vi, beforeEach } from "vitest";

const query = vi.fn(async (_sql: string, _params?: unknown[]) => ({ rows: [] }));
vi.mock("@/lib/db", () => ({ getPool: () => ({ query }) }));

import { withAudit, recordAudit } from "@/lib/admin/audit";

const entry = { actorUserId: "admin-1", action: "stop_workspace", targetType: "workspace" as const, targetId: "w1" };

beforeEach(() => { query.mockClear(); query.mockResolvedValue({ rows: [] }); });

describe("recordAudit", () => {
  it("행을 하나 쓴다", async () => {
    await recordAudit(entry);
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0][1]).toEqual(["admin-1", "stop_workspace", "workspace", "w1", "{}"]);
  });
});

describe("withAudit", () => {
  it("기록을 먼저 쓰고 나서 동작한다", async () => {
    const order: string[] = [];
    query.mockImplementation(async () => { order.push("audit"); return { rows: [] }; });
    await withAudit(entry, async () => { order.push("action"); });
    expect(order).toEqual(["audit", "action"]);
  });

  it("기록에 실패하면 동작하지 않는다", async () => {
    query.mockRejectedValue(new Error("db down"));
    const action = vi.fn(async () => {});
    await expect(withAudit(entry, action)).rejects.toThrow("db down");
    expect(action).not.toHaveBeenCalled();
  });

  it("동작이 실패하면 실패 행을 하나 더 쓰고 원래 오류를 올린다", async () => {
    await expect(
      withAudit(entry, async () => { throw new Error("coder 500"); }),
    ).rejects.toThrow("coder 500");
    expect(query).toHaveBeenCalledTimes(2);
    expect(query.mock.calls[1][1]?.[1]).toBe("stop_workspace_failed");
  });

  it("실패 기록이 또 실패해도 원래 오류를 가리지 않는다", async () => {
    query.mockImplementationOnce(async () => ({ rows: [] })).mockRejectedValue(new Error("db down"));
    await expect(
      withAudit(entry, async () => { throw new Error("coder 500"); }),
    ).rejects.toThrow("coder 500");
  });
});
