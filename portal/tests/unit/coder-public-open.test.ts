import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/http", () => ({ userCoder: vi.fn(), userCoderFor: vi.fn() }));
vi.mock("@/lib/admin/audit", () => ({ recordAudit: vi.fn(async (_e: unknown) => {}) }));
vi.mock("@/lib/workspaces", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/workspaces")>()),
  listWorkspaceViews: vi.fn(),
}));
vi.mock("@/lib/admin/profiles", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/admin/profiles")>()),
  readEffectiveStatus: vi.fn(async () => "active"),
}));

import { userCoder, userCoderFor } from "@/lib/http";
import { listWorkspaceViews } from "@/lib/workspaces";
import { readEffectiveStatus } from "@/lib/admin/profiles";
import { issueOpenTicket, redeemOpenTicket, resetUsedTickets, TICKET_TTL_MS } from "@/lib/coder/open-ticket";
import { GET as openGET } from "@/app/api/workspaces/[id]/open/route";
import { GET as exchangeGET } from "@/app/lab-portal/open/route";

const asMock = (fn: unknown) => fn as unknown as ReturnType<typeof vi.fn>;
const UUID = "11111111-1111-1111-1111-111111111111";
const WHO = { userId: "u1", email: "alice@lab.local", workspaceId: UUID };
const ctx = { coder: {} as any, baseUrl: "http://100.100.1.10:30080", getToken: async () => "tok-abc", userId: "u1", email: "alice@lab.local" };
const envBackup = { ...process.env };

beforeEach(() => {
  vi.clearAllMocks();
  resetUsedTickets();
  process.env.PORTAL_TOKEN_ENC_KEY = Buffer.alloc(32, 7).toString("base64");
  process.env.CODER_PUBLIC_URL = "https://coder.example.test";
  process.env.SUPABASE_PUBLIC_URL = "https://icrap.example.test";
});
afterEach(() => { process.env = { ...envBackup }; });

describe("open ticket", () => {
  it("발급한 것은 한 번 교환된다", () => {
    const t = issueOpenTicket(WHO);
    expect(redeemOpenTicket(t)).toMatchObject(WHO);
  });
  it("두 번째 교환은 거부한다(1회용)", () => {
    const t = issueOpenTicket(WHO);
    redeemOpenTicket(t);
    expect(redeemOpenTicket(t)).toBeNull();
  });
  it("만료되면 거부한다", () => {
    const now = Date.now();
    const t = issueOpenTicket(WHO, now);
    expect(redeemOpenTicket(t, now + TICKET_TTL_MS + 1)).toBeNull();
  });
  it("내용을 바꾸면 서명이 맞지 않아 거부한다 — 남의 워크스페이스로 바꿔치기 방지", () => {
    const [p, mac] = issueOpenTicket(WHO).split(".");
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(p, "base64url").toString()), userId: "u2" })).toString("base64url");
    expect(redeemOpenTicket(`${forged}.${mac}`)).toBeNull();
  });
  it("다른 키로 서명한 것은 거부한다", () => {
    const t = issueOpenTicket(WHO);
    process.env.PORTAL_TOKEN_ENC_KEY = Buffer.alloc(32, 9).toString("base64");
    expect(redeemOpenTicket(t)).toBeNull();
  });
  it.each([[null], [""], ["abc"], ["a.b.c"]])("형식이 틀린 값(%s)은 거부한다", (t) => {
    expect(redeemOpenTicket(t as string | null)).toBeNull();
  });
});

describe("/api/workspaces/[id]/open — 공개 도메인", () => {
  const req = (host: string) => new Request("https://icrap.example.test/api/workspaces/x/open", { headers: { host } });

  it("공개 포털 호스트면 쿠키 없이 공개 Coder 의 교환 경로로 티켓을 들려 보낸다", async () => {
    asMock(userCoder).mockResolvedValue(ctx);
    asMock(listWorkspaceViews).mockResolvedValue([{ id: UUID, url: "https://coder.example.test/@alice/box" }]);
    const res = await openGET(req("icrap.example.test"), { params: { id: UUID } });
    expect(res.status).toBe(302);
    const loc = res.headers.get("location") ?? "";
    expect(loc.startsWith("https://coder.example.test/lab-portal/open?t=")).toBe(true);
    expect(res.headers.get("set-cookie")).toBeNull();
    const t = decodeURIComponent(loc.split("t=")[1]);
    expect(redeemOpenTicket(t)).toMatchObject(WHO);
  });
  it("본인 워크스페이스가 아니면 티켓을 만들지 않는다(404)", async () => {
    asMock(userCoder).mockResolvedValue(ctx);
    asMock(listWorkspaceViews).mockResolvedValue([{ id: "other", url: "x" }]);
    expect((await openGET(req("icrap.example.test"), { params: { id: UUID } })).status).toBe(404);
  });
  it("tailnet 호스트면 예전처럼 같은 호스트에 쿠키를 심는다", async () => {
    asMock(userCoder).mockResolvedValue(ctx);
    asMock(listWorkspaceViews).mockResolvedValue([{ id: UUID, url: "http://100.100.1.10:30080/@alice/box" }]);
    const res = await openGET(req("100.100.1.10:4000"), { params: { id: UUID } });
    expect(res.headers.get("location")).toBe("http://100.100.1.10:30080/@alice/box");
    expect(res.headers.get("set-cookie") ?? "").toContain("coder_session_token=tok-abc");
  });
  it("CODER_PUBLIC_URL 이 없으면 공개 호스트여도 예전 동작이다", async () => {
    delete process.env.CODER_PUBLIC_URL;
    asMock(userCoder).mockResolvedValue(ctx);
    asMock(listWorkspaceViews).mockResolvedValue([{ id: UUID, url: "http://icrap.example.test:30080/@alice/box" }]);
    const res = await openGET(req("icrap.example.test"), { params: { id: UUID } });
    expect(res.headers.get("location")).toBe("http://icrap.example.test:30080/@alice/box");
  });
});

describe("/lab-portal/open — 공개 Coder 호스트의 티켓 교환", () => {
  it("요청마다 실행된다(force-dynamic) — 빠지면 빌드 때 404 로 굳는다", async () => {
    expect((await import("@/app/lab-portal/open/route")).dynamic).toBe("force-dynamic");
  });

  const ex = (t: string | null, host = "coder.example.test") =>
    exchangeGET(new Request(`https://coder.example.test/lab-portal/open${t === null ? "" : `?t=${encodeURIComponent(t)}`}`, { headers: { host } }));

  it("정상 티켓이면 이 호스트 전용 Secure 쿠키를 심고 워크스페이스로 보낸다", async () => {
    asMock(userCoderFor).mockResolvedValue(ctx);
    asMock(listWorkspaceViews).mockResolvedValue([{ id: UUID, url: "https://coder.example.test/@alice/box" }]);
    const res = await ex(issueOpenTicket(WHO));
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("https://coder.example.test/@alice/box");
    const cookie = res.headers.get("set-cookie") ?? "";
    expect(cookie).toContain("coder_session_token=tok-abc");
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("Secure");
    expect(cookie.toLowerCase()).not.toContain("domain=");
    expect(asMock(userCoderFor)).toHaveBeenCalledWith({ userId: "u1", email: "alice@lab.local" });
  });
  it("같은 티켓을 두 번 쓰면 400", async () => {
    asMock(userCoderFor).mockResolvedValue(ctx);
    asMock(listWorkspaceViews).mockResolvedValue([{ id: UUID, url: "https://coder.example.test/@alice/box" }]);
    const t = issueOpenTicket(WHO);
    await ex(t);
    expect((await ex(t)).status).toBe(400);
  });
  it("티켓이 없거나 틀리면 400 이고 Coder 를 부르지 않는다", async () => {
    expect((await ex(null)).status).toBe(400);
    expect((await ex("bogus.sig")).status).toBe(400);
    expect(userCoderFor).not.toHaveBeenCalled();
  });
  it("공개 Coder 호스트가 아닌 곳으로 들어오면 404 — 포털 호스트에 쿠키를 심지 않는다", async () => {
    expect((await ex(issueOpenTicket(WHO), "icrap.example.test")).status).toBe(404);
  });
  it("그 사이 정지·만료됐으면 403", async () => {
    asMock(readEffectiveStatus).mockResolvedValueOnce("suspended");
    expect((await ex(issueOpenTicket(WHO))).status).toBe(403);
    expect(userCoderFor).not.toHaveBeenCalled();
  });
  it("상태를 못 읽으면 닫는다(403)", async () => {
    asMock(readEffectiveStatus).mockRejectedValueOnce(new Error("db down"));
    expect((await ex(issueOpenTicket(WHO))).status).toBe(403);
  });
  it("티켓의 워크스페이스가 본인 목록에 없으면 404", async () => {
    asMock(userCoderFor).mockResolvedValue(ctx);
    asMock(listWorkspaceViews).mockResolvedValue([]);
    expect((await ex(issueOpenTicket(WHO))).status).toBe(404);
  });
  it("CODER_PUBLIC_URL 이 없으면 404", async () => {
    delete process.env.CODER_PUBLIC_URL;
    expect((await ex(issueOpenTicket(WHO))).status).toBe(404);
  });
});
