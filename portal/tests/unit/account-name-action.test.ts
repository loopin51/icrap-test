import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/supabase/server", () => ({ createServerSupabase: vi.fn(), createOAuthStartSupabase: vi.fn() }));
vi.mock("next/headers", () => ({ headers: () => new Headers(), cookies: () => ({ set: vi.fn() }) }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
const { revalidatePath, requireActiveUser, changeOwnDisplayName } = vi.hoisted(() => ({
  revalidatePath: vi.fn((_p: string) => {}),
  requireActiveUser: vi.fn(async (): Promise<unknown> => ({ ok: true, userId: "u-me", email: "me@lab.kr", profile: { role: "researcher" } })),
  changeOwnDisplayName: vi.fn(async (_u: string, _e: string, raw: string): Promise<unknown> => ({ ok: true, changed: true, name: raw.trim() })),
}));
vi.mock("next/cache", () => ({ revalidatePath }));
vi.mock("@/lib/admin/guard", () => ({ requireActiveUser }));
vi.mock("@/lib/account-name", () => ({ changeOwnDisplayName }));
vi.mock("@/lib/admin/audit", () => ({ recordAuditQuietly: vi.fn() }));

import { changeDisplayName } from "@/app/account/actions";

const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("changeDisplayName", () => {
  it("세션의 본인만 바꾼다 — 폼에 다른 사용자 id 를 넣어도 무시한다", async () => {
    expect(await changeDisplayName(null, form({ displayName: " 김연구 ", userId: "u-other" }))).toEqual({ ok: true, name: "김연구" });
    expect(changeOwnDisplayName).toHaveBeenCalledWith("u-me", "me@lab.kr", " 김연구 ");
    expect(revalidatePath).toHaveBeenCalledWith("/account");
  });

  it("정지·만료·미로그인은 아무것도 바꾸지 않는다", async () => {
    requireActiveUser.mockResolvedValueOnce({ ok: false, reason: "inactive" });
    expect(await changeDisplayName(null, form({ displayName: "x" }))).toMatchObject({ error: expect.any(String) });
    expect(changeOwnDisplayName).not.toHaveBeenCalled();
  });

  it("검증 오류는 그 문구를, DB 오류는 원문 없이 고정 문구를 돌려준다", async () => {
    changeOwnDisplayName.mockResolvedValueOnce({ ok: false, error: "이름은 60자 이하여야 합니다." });
    expect(await changeDisplayName(null, form({ displayName: "x" }))).toEqual({ error: "이름은 60자 이하여야 합니다." });
    changeOwnDisplayName.mockRejectedValueOnce(new Error('relation "platform.profiles" does not exist'));
    const r = await changeDisplayName(null, form({ displayName: "x" }));
    expect(r?.error).toBe("이름을 바꾸지 못했습니다. 잠시 후 다시 시도하십시오.");
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});
