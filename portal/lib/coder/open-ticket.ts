import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

// 공개 도메인에서 워크스페이스를 여는 1회용 티켓.
//
// 왜 필요한가: 포털(icrap.example.test)과 공개 Coder(coder.example.test)는 호스트가 달라, 포털이 심은
// Coder 세션 쿠키가 Coder 로 가지 않는다. 상위 도메인(.example.test) 쿠키로 풀면 같은 도메인 아래의
// **다른 서비스 전부**가 Coder 토큰을 받게 된다. 그래서 Coder 호스트의 경로 하나(/lab-portal/)만 포털로
// 보내고, 거기서 티켓을 쿠키로 바꿔 **Coder 호스트에만** 심는다(app/lab-portal/open).
//
// 티켓에는 Coder 토큰을 넣지 않는다 — 사용자·워크스페이스·만료만 담고 HMAC 으로 서명한다. 교환하는 쪽이
// DB 의 봉인 토큰을 직접 꺼낸다. URL 에 실려 로그·기록에 남을 수 있으므로 60초·1회용으로 짧게 둔다.
export const TICKET_TTL_MS = 60_000;

// purpose 가 "cli" 면 워크스페이스 없이 Coder 세션만 심고 Coder 의 /cli-auth(세션 토큰 화면)로 보낸다(`coder login` 용).
// 없으면 워크스페이스 열기다. 서명 안에 들어 있어 바꿔치기할 수 없다.
export interface OpenTicket { userId: string; email: string; workspaceId: string; purpose?: "cli"; exp: number; jti: string }

// PORTAL_TOKEN_ENC_KEY 에서 용도별 키를 파생한다 — 같은 키를 암호화(AES-GCM)와 서명에 그대로 쓰지 않는다.
function macKey(): Buffer {
  const raw = process.env.PORTAL_TOKEN_ENC_KEY;
  if (!raw) throw new Error("Missing required env: PORTAL_TOKEN_ENC_KEY");
  return createHmac("sha256", Buffer.from(raw, "base64")).update("coder-open-ticket/v1").digest();
}

const b64url = (b: Buffer) => b.toString("base64url");
const sign = (payload: string) => createHmac("sha256", macKey()).update(payload).digest();

export function issueOpenTicket(who: { userId: string; email: string; workspaceId: string; purpose?: "cli" }, now: number = Date.now()): string {
  const t: OpenTicket = { ...who, exp: now + TICKET_TTL_MS, jti: randomBytes(16).toString("hex") };
  const payload = b64url(Buffer.from(JSON.stringify(t)));
  return `${payload}.${b64url(sign(payload))}`;
}

// 쓴 티켓 id. 포털 컨테이너가 하나라 메모리로 충분하다(재시작하면 비지만 티켓도 60초면 죽는다).
const used = new Map<string, number>();

export function resetUsedTickets(): void { used.clear(); }

// 서명·만료·재사용을 모두 통과해야 신원을 준다. 어느 하나라도 틀리면 null(이유를 밖에 알리지 않는다).
export function redeemOpenTicket(ticket: string | null, now: number = Date.now()): OpenTicket | null {
  if (!ticket) return null;
  const [payload, mac, extra] = ticket.split(".");
  if (!payload || !mac || extra !== undefined) return null;
  const want = sign(payload);
  const got = Buffer.from(mac, "base64url");
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  let t: OpenTicket;
  try { t = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as OpenTicket; } catch { return null; }
  if (typeof t.exp !== "number" || t.exp <= now || typeof t.jti !== "string") return null;
  for (const [k, exp] of used) if (exp <= now) used.delete(k);
  if (used.has(t.jti)) return null;
  used.set(t.jti, t.exp);
  return t;
}
