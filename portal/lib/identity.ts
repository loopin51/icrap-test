import type { CoderClient } from "./coder/client";
import type { CoderUser } from "./coder/types";
import { CoderError } from "./coder/client";
import { createHash } from "node:crypto";
import { seal, unseal } from "./crypto";
import { withKeyLock } from "./key-lock";

export interface IdentityRow { user_id: string; coder_user_id: string; coder_username: string; coder_token: string; }
export interface SupabaseAdmin {
  readIdentity(userId: string): Promise<Pick<IdentityRow, "coder_token" | "coder_user_id" | "coder_username"> | null>;
  writeIdentity(row: IdentityRow): Promise<void>;
}

export interface IdentityDeps {
  userId: string;
  email: string;
  admin: SupabaseAdmin;
  adminCoder: CoderClient;
  // 정적 토큰이 아니라 공급자를 받는다 — 저장된 토큰이 만료되면 401 을 신호로 재발급해야 한다.
  makeUserCoder: (opts: { getToken: () => Promise<string>; onUnauthorized: () => void }) => CoderClient;
}

// ⚠️ 절단(32자) 뒤에 하이픈을 한 번 더 걷는다 — 32번째 글자가 `-` 이면 끝이 `-` 인 이름이 나오고 Coder 는
// 그런 이름을 400 으로 거부한다(409 가 아니라 복구도 없다). 전에 유효했던 이름(끝이 `-` 가 아닌 것)은 그대로다.
export function usernameFromEmail(email: string): string {
  return email.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+/g, "").slice(0, 32).replace(/-+$/g, "") || "user";
}

/**
 * 사용자 이름은 이메일을 뭉개서 만든다(영숫자 외는 `-`, 32자 절단) — 서로 다른 이메일이 같은 이름이 될 수
 * 있다(kim.minsu@x / kim_minsu@x). 그래서 409 가 나도 "그 이름의 사용자 = 이 사람" 이 아니다.
 * 같은 사람인지는 Coder 사용자 객체의 이메일로 확인하고, 아니면 이름만 다르게 해 새로 만든다.
 * 기존 사용자의 이름 도출은 바꾸지 않는다(바꾸면 이미 만든 Coder 계정이 고아가 된다) — 충돌한 새 사용자만
 * 이메일 해시 꼬리표가 붙은 이름으로 간다. 꼬리표는 이메일에서 결정되므로 재시도(부분실패 복구)도 같은 이름을 찾는다.
 */
function collisionUsername(email: string): string {
  const tag = createHash("sha256").update(email.trim().toLowerCase()).digest("hex").slice(0, 8);
  const head = usernameFromEmail(email).slice(0, 32 - 1 - tag.length).replace(/-+$/g, "");
  return `${head || "user"}-${tag}`;
}

const sameEmail = (a: string | undefined, b: string) =>
  typeof a === "string" && a.trim().toLowerCase() === b.trim().toLowerCase();

// "이미 있다" 는 409 만이 아니다. Coder 는 사전 확인을 지난 두 요청이 삽입에서 부딪히면 늦은 쪽에
// 500 + detail "duplicate key value violates unique constraint …" 를 준다(2026-10-16 실제 Coder 로 재현).
// 부딪힌 삽입은 먼저 커밋된 행을 기다린 뒤 실패하므로, 이어서 하는 getUser 는 그 사용자를 찾는다.
function alreadyExists(e: unknown): boolean {
  if (!(e instanceof CoderError)) return false;
  return e.status === 409 || (e.status === 500 && /duplicate key value/i.test(e.detail ?? ""));
}

async function createOrRecoverCoderUser(deps: IdentityDeps, password: string, orgId: string): Promise<CoderUser> {
  const candidates = [usernameFromEmail(deps.email), collisionUsername(deps.email)];
  for (const [i, username] of candidates.entries()) {
    try {
      return await deps.adminCoder.createUser({ email: deps.email, username, password, organizationIds: [orgId] });
    } catch (e) {
      if (!alreadyExists(e)) throw e;
    }
    // 부분실패 복구: createUser 성공 후 writeIdentity 실패로 매핑이 없는 상태에서 재시도하면
    // Coder가 409(사용자 이미 존재)를 낸다 → 기존 사용자를 조회해 이어서 토큰을 발급한다.
    // ⚠️ 이메일이 이 사람의 것일 때만. 확인하지 못하면(이메일 불일치·응답에 없음) 남의 계정이다 — 닫는다.
    const existing = await deps.adminCoder.getUser(username);
    if (sameEmail(existing.email, deps.email)) return existing;
    if (i === candidates.length - 1) break;
  }
  throw new Error("coder username collision: a different person's Coder account holds the derived username");
}

export async function getOrCreateCoderClient(deps: IdentityDeps): Promise<CoderClient> {
  const stored = await deps.admin.readIdentity(deps.userId);
  if (stored) return fromStored(deps, stored);
  // 신규 사용자의 첫 화면은 API 를 여러 개 동시에 부른다. 같은 사람의 생성은 한 줄로 세우고, 차례가 오면
  // 신원을 다시 읽는다 — 앞 요청이 만들어 두었으면 그것을 쓴다. 각자 만들면 Coder 계정 생성이 경합하고
  // (위 alreadyExists) 토큰도 요청 수만큼 생긴다. 잠금은 프로세스 안에서만 유효하다(lib/key-lock.ts) —
  // 프로세스 밖 경합(검증 컨테이너 등)은 alreadyExists 가 받는다.
  return withKeyLock(`coder-identity:${deps.userId}`, async () => {
    const again = await deps.admin.readIdentity(deps.userId);
    if (again) return fromStored(deps, again);
    const { token, coderUserId, coderUsername } = await provision(deps);
    return deps.makeUserCoder(refreshingToken(deps, { token, coderUserId, coderUsername }));
  });
}

// 저장된 토큰을 그대로 믿으면 안 된다: Coder 는 토큰에 수명이 있어 봉인해 둔 토큰이 만료된다
// (2026-09-02 에 실제로 전 사용자의 토큰이 한꺼번에 죽었다). 401 을 만나면 관리자 권한으로
// 같은 Coder 사용자에게 새 토큰을 발급해 다시 봉인·저장한다.
function fromStored(deps: IdentityDeps, row: Pick<IdentityRow, "coder_token" | "coder_user_id" | "coder_username">): CoderClient {
  return deps.makeUserCoder(
    refreshingToken(deps, {
      token: unseal(row.coder_token),
      coderUserId: row.coder_user_id,
      coderUsername: row.coder_username,
    }),
  );
}

async function provision(deps: IdentityDeps) {
  const password = cryptoRandomPassword();
  // Coder v2는 사용자 생성 시 조직 id가 필수 → 관리 토큰 사용자의 첫 조직에 배치.
  const adminMe = await deps.adminCoder.getMe();
  const orgId = adminMe.organization_ids[0];
  if (!orgId) throw new Error("coder admin has no organization");
  const user = await createOrRecoverCoderUser(deps, password, orgId);
  const token = await deps.adminCoder.createUserToken(user.id);
  await deps.admin.writeIdentity({
    user_id: deps.userId,
    coder_user_id: user.id,
    coder_username: user.username,
    coder_token: seal(token),
  });
  return { token, coderUserId: user.id, coderUsername: user.username };
}

/** 401 을 신호로 Coder 토큰을 재발급하고 다시 봉인해 저장하는 토큰 공급자를 만든다. */
function refreshingToken(
  deps: IdentityDeps,
  seed: { token: string; coderUserId: string; coderUsername: string },
) {
  let cached = seed.token;
  let stale = false;
  let inFlight: Promise<string> | null = null;

  async function mint(): Promise<string> {
    const fresh = await deps.adminCoder.createUserToken(seed.coderUserId);
    await deps.admin.writeIdentity({
      user_id: deps.userId,
      coder_user_id: seed.coderUserId,
      coder_username: seed.coderUsername,
      coder_token: seal(fresh),
    });
    cached = fresh;
    stale = false;
    return fresh;
  }

  return {
    async getToken() {
      if (!stale) return cached;
      // 한 요청이 여러 Coder 호출을 하다 동시에 401 을 맞아도 재발급은 한 번만.
      if (!inFlight) inFlight = mint().finally(() => { inFlight = null; });
      return inFlight;
    },
    onUnauthorized() {
      stale = true;
    },
  };
}

function cryptoRandomPassword(): string {
  // 포털이 Coder 사용자를 관리 — 사용자는 직접 로그인하지 않으므로 강한 랜덤 비밀번호를 버린다.
  return "Pw-" + Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString("base64url");
}
