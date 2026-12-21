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

import { loadDesiredPolicy, syncWorkspacePolicyQuietly, POLICY_PATH } from "@/lib/workspace-policy";
import { withKeyLock } from "@/lib/key-lock";

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("개수 제한 면제 명부", () => {
  it("관리자의 Coder id 만 unlimited 로 담는다", async () => {
    query.mockResolvedValue({ rows: [{ coder_user_id: "c1" }, { coder_user_id: "c2" }] });
    expect(await loadDesiredPolicy()).toEqual({ c1: "unlimited", c2: "unlimited" });
    expect(query.mock.calls[0][0]).toMatch(/role = 'admin'/);
  });
  it("강등된 사람은 명부에서 지운다(null)", async () => {
    jobsCfg.mockReturnValue({});
    query.mockResolvedValue({ rows: [{ coder_user_id: "c1" }] });
    client.getJson.mockResolvedValue({ data: { c1: "unlimited", old: "unlimited" } });
    expect(await syncWorkspacePolicyQuietly()).toEqual({ ok: true, changed: 1 });
    expect(client.patchJson).toHaveBeenCalledWith(POLICY_PATH, { data: { old: null } });
  });
  it("잡 토큰이 없거나 실패해도 던지지 않는다", async () => {
    jobsCfg.mockReturnValue(null);
    expect(await syncWorkspacePolicyQuietly()).toEqual({ ok: false, reason: "jobs_token_missing" });
    jobsCfg.mockReturnValue({});
    query.mockRejectedValue(new Error("db down"));
    expect(await syncWorkspacePolicyQuietly()).toEqual({ ok: false, reason: "db down" });
  });
});

describe("withKeyLock", () => {
  it("같은 키는 차례로, 다른 키는 동시에 돈다", async () => {
    const order: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const a = withKeyLock("k", async () => { order.push("a-start"); await gate; order.push("a-end"); });
    const b = withKeyLock("k", async () => { order.push("b-start"); });
    const c = withKeyLock("other", async () => { order.push("c"); });
    await c;
    expect(order).toEqual(["a-start", "c"]);
    release();
    await Promise.all([a, b]);
    expect(order).toEqual(["a-start", "c", "a-end", "b-start"]);
  });
  it("앞 차례가 실패해도 다음 차례는 돈다", async () => {
    await expect(withKeyLock("k2", async () => { throw new Error("x"); })).rejects.toThrow("x");
    expect(await withKeyLock("k2", async () => 7)).toBe(7);
  });
});
