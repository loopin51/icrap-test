import { describe, it, expect, vi, beforeAll } from "vitest";
import { randomBytes } from "node:crypto";
import { getOrCreateCoderClient, usernameFromEmail } from "@/lib/identity";
import { CoderError } from "@/lib/coder/client";
import { seal, unseal } from "@/lib/crypto";

beforeAll(() => { process.env.PORTAL_TOKEN_ENC_KEY = randomBytes(32).toString("base64"); });

function fakeCoder(overrides: Record<string, unknown> = {}) {
  return { createUser: vi.fn(), createUserToken: vi.fn(), getUser: vi.fn(), getMe: vi.fn(), listTemplates: vi.fn(),
    listMyWorkspaces: vi.fn(), createWorkspace: vi.fn(), setTransition: vi.fn(), getWorkspace: vi.fn(), ...overrides } as any;
}

describe("getOrCreateCoderClient", () => {
  it("reuses stored identity when present (no Coder user creation)", async () => {
    const admin = { readIdentity: vi.fn(async () => ({ coder_token: seal("stored-tok"), coder_user_id: "cu", coder_username: "alice" })), writeIdentity: vi.fn() };
    const adminCoder = fakeCoder();
    let given: any;
    const makeUserCoder = vi.fn((o: any) => { given = o; return fakeCoder(); });
    await getOrCreateCoderClient({ userId: "u1", email: "a@x.io", admin, adminCoder, makeUserCoder });
    expect(adminCoder.createUser).not.toHaveBeenCalled();
    expect(await given.getToken()).toBe("stored-tok");
  });

  it("creates Coder user + token, seals and persists when absent", async () => {
    const admin = { readIdentity: vi.fn(async () => null), writeIdentity: vi.fn(async (_row: any) => {}) };
    const adminCoder = fakeCoder({
      getMe: vi.fn(async () => ({ id: "admin", username: "admin", organization_ids: ["org-1"] })),
      createUser: vi.fn(async () => ({ id: "cu9", username: "u_a_x_io", organization_ids: ["org-1"] })),
      createUserToken: vi.fn(async () => "fresh-tok"),
    });
    let given: any;
    const makeUserCoder = vi.fn((o: any) => { given = o; return fakeCoder(); });
    await getOrCreateCoderClient({ userId: "u1", email: "a@x.io", admin, adminCoder, makeUserCoder });
    expect(adminCoder.createUser).toHaveBeenCalledOnce();
    expect(adminCoder.createUser.mock.calls[0][0]).toMatchObject({ organizationIds: ["org-1"] });
    expect(admin.writeIdentity).toHaveBeenCalledOnce();
    const written = admin.writeIdentity.mock.calls[0][0];
    expect(written.user_id).toBe("u1");
    expect(written.coder_token).not.toBe("fresh-tok"); // sealed
    expect(await given.getToken()).toBe("fresh-tok");
  });

  it("recovers from a partial failure: createUser 409 → getUser + fresh token", async () => {
    const admin = { readIdentity: vi.fn(async () => null), writeIdentity: vi.fn(async (_row: any) => {}) };
    const adminCoder = fakeCoder({
      getMe: vi.fn(async () => ({ id: "admin", username: "admin", organization_ids: ["org-1"] })),
      createUser: vi.fn(async () => { throw new CoderError(409, "user already exists"); }),
      getUser: vi.fn(async () => ({ id: "cu-existing", username: "u_a_x_io", organization_ids: ["org-1"], email: "A@x.io" })),
      createUserToken: vi.fn(async () => "recovered-tok"),
    });
    let given: any;
    const makeUserCoder = vi.fn((o: any) => { given = o; return fakeCoder(); });
    await getOrCreateCoderClient({ userId: "u1", email: "a@x.io", admin, adminCoder, makeUserCoder });
    expect(adminCoder.getUser).toHaveBeenCalledOnce();
    expect(adminCoder.createUserToken).toHaveBeenCalledWith("cu-existing");
    const written = admin.writeIdentity.mock.calls[0][0];
    expect(written.coder_user_id).toBe("cu-existing");
    expect(await given.getToken()).toBe("recovered-tok");
  });

  // 사용자 이름 도출은 손실이 있다(kim.minsu@x 와 kim_minsu@x 는 같은 이름). 409 의 상대가 이 사람이라는 보장이 없다.
  describe("createUser 409 — 이름이 같은 다른 사람의 Coder 계정", () => {
    const org = { getMe: vi.fn(async () => ({ id: "admin", username: "admin", organization_ids: ["org-1"] })) };
    const noIdentity = () => ({ readIdentity: vi.fn(async () => null), writeIdentity: vi.fn(async (_row: any) => {}) });
    const taken = (email: string | undefined) => ({ id: "cu-victim", username: "kim-minsu-lab-kr", organization_ids: ["org-1"], email });

    it("이메일이 다르면 그 계정으로 토큰을 만들지 않고, 이메일 해시 꼬리표가 붙은 이름으로 새로 만든다", async () => {
      const admin = noIdentity();
      const createUser = vi.fn()
        .mockRejectedValueOnce(new CoderError(409, "exists"))
        .mockImplementationOnce(async (i: any) => ({ id: "cu-new", username: i.username, organization_ids: ["org-1"], email: i.email }));
      const adminCoder = fakeCoder({ ...org, createUser, getUser: vi.fn(async () => taken("kim.minsu@lab.kr")), createUserToken: vi.fn(async () => "tok") });
      await getOrCreateCoderClient({ userId: "u2", email: "kim_minsu@lab.kr", admin, adminCoder, makeUserCoder: vi.fn(() => fakeCoder()) });
      expect(adminCoder.createUserToken).toHaveBeenCalledWith("cu-new");
      expect(adminCoder.createUserToken).not.toHaveBeenCalledWith("cu-victim");
      const second = createUser.mock.calls[1][0].username as string;
      expect(second).toMatch(/^kim-minsu-lab-kr-[0-9a-f]{8}$/);
      expect(second).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
      expect(second.length).toBeLessThanOrEqual(32);
      expect(admin.writeIdentity.mock.calls[0][0].coder_user_id).toBe("cu-new");
    });

    it("꼬리표 이름까지 남의 것이면 토큰을 만들지 않고 실패한다", async () => {
      const admin = noIdentity();
      const adminCoder = fakeCoder({
        ...org,
        createUser: vi.fn(async () => { throw new CoderError(409, "exists"); }),
        getUser: vi.fn(async () => taken("someone@else.io")),
      });
      await expect(getOrCreateCoderClient({ userId: "u2", email: "kim_minsu@lab.kr", admin, adminCoder, makeUserCoder: vi.fn() })).rejects.toThrow(/collision/);
      expect(adminCoder.createUserToken).not.toHaveBeenCalled();
      expect(admin.writeIdentity).not.toHaveBeenCalled();
    });

    it("응답에 이메일이 없으면 확인할 수 없으므로 닫는다", async () => {
      const admin = noIdentity();
      const adminCoder = fakeCoder({
        ...org,
        createUser: vi.fn(async () => { throw new CoderError(409, "exists"); }),
        getUser: vi.fn(async () => taken(undefined)),
      });
      await expect(getOrCreateCoderClient({ userId: "u2", email: "kim_minsu@lab.kr", admin, adminCoder, makeUserCoder: vi.fn() })).rejects.toThrow(/collision/);
      expect(adminCoder.createUserToken).not.toHaveBeenCalled();
    });

    it("꼬리표 이름으로 만들다 쓰기가 실패한 뒤 재시도하면 같은 사용자를 이어받는다", async () => {
      const admin = noIdentity();
      let tagged = "";
      const getUser = vi.fn(async (u: string) => (u === "kim-minsu-lab-kr" ? taken("kim.minsu@lab.kr") : { id: "cu-new", username: u, organization_ids: ["org-1"], email: "kim_minsu@lab.kr" }));
      const createUser = vi.fn(async (i: any) => { tagged = i.username; throw new CoderError(409, "exists"); });
      const adminCoder = fakeCoder({ ...org, createUser, getUser, createUserToken: vi.fn(async () => "tok") });
      await getOrCreateCoderClient({ userId: "u2", email: "kim_minsu@lab.kr", admin, adminCoder, makeUserCoder: vi.fn(() => fakeCoder()) });
      expect(getUser).toHaveBeenLastCalledWith(tagged);
      expect(adminCoder.createUserToken).toHaveBeenCalledWith("cu-new");
    });
  });

  // 신규 사용자의 첫 화면은 요청 여러 개를 동시에 보낸다. Coder 는 사전 확인을 지난 뒤 삽입에서 부딪힌 쪽에
  // 409 가 아니라 500 + detail "duplicate key …" 를 준다(2026-10-16 실제 Coder 로 재현).
  it("createUser 500 duplicate key (동시 생성 경합) 도 409 처럼 기존 사용자를 이어받는다", async () => {
    const admin = { readIdentity: vi.fn(async () => null), writeIdentity: vi.fn(async (_row: any) => {}) };
    const adminCoder = fakeCoder({
      getMe: vi.fn(async () => ({ id: "admin", username: "admin", organization_ids: ["org-1"] })),
      createUser: vi.fn(async () => {
        throw new CoderError(500, "Internal error creating user.", 'execute transaction: create user: pq: duplicate key value violates unique constraint "idx_users_email"');
      }),
      getUser: vi.fn(async () => ({ id: "cu-raced", username: "a-x-io", organization_ids: ["org-1"], email: "a@x.io" })),
      createUserToken: vi.fn(async () => "raced-tok"),
    });
    let given: any;
    await getOrCreateCoderClient({ userId: "u-race", email: "a@x.io", admin, adminCoder, makeUserCoder: vi.fn((o: any) => { given = o; return fakeCoder(); }) });
    expect(adminCoder.createUserToken).toHaveBeenCalledWith("cu-raced");
    expect(admin.writeIdentity.mock.calls[0][0].coder_user_id).toBe("cu-raced");
    expect(await given.getToken()).toBe("raced-tok");
  });

  it("같은 사용자의 첫 요청이 동시에 와도 Coder 사용자는 한 번만 만들고 모두 같은 토큰을 받는다", async () => {
    let stored: any = null;
    const admin = { readIdentity: vi.fn(async () => stored), writeIdentity: vi.fn(async (row: any) => { stored = row; }) };
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const adminCoder = fakeCoder({
      getMe: vi.fn(async () => ({ id: "admin", username: "admin", organization_ids: ["org-1"] })),
      createUser: vi.fn(async (i: any) => { await gate; return { id: "cu-once", username: i.username, organization_ids: ["org-1"], email: i.email }; }),
      createUserToken: vi.fn(async () => "once-tok"),
    });
    const tokens: Array<() => Promise<string>> = [];
    const call = () => getOrCreateCoderClient({ userId: "u-burst", email: "b@x.io", admin, adminCoder,
      makeUserCoder: vi.fn((o: any) => { tokens.push(o.getToken); return fakeCoder(); }) });
    const all = Promise.all([call(), call(), call()]);
    await new Promise((r) => setTimeout(r, 0));
    release();
    await all;
    expect(adminCoder.createUser).toHaveBeenCalledOnce();
    expect(adminCoder.createUserToken).toHaveBeenCalledOnce();
    expect(admin.writeIdentity).toHaveBeenCalledOnce();
    expect(await Promise.all(tokens.map((g) => g()))).toEqual(["once-tok", "once-tok", "once-tok"]);
  });

  it("동시 생성이 실패하면 다음 요청은 처음부터 다시 시도한다(실패를 붙잡아 두지 않는다)", async () => {
    const admin = { readIdentity: vi.fn(async () => null), writeIdentity: vi.fn(async (_row: any) => {}) };
    const createUser = vi.fn()
      .mockRejectedValueOnce(new CoderError(503, "unavailable"))
      .mockImplementationOnce(async (i: any) => ({ id: "cu-2nd", username: i.username, organization_ids: ["org-1"], email: i.email }));
    const adminCoder = fakeCoder({
      getMe: vi.fn(async () => ({ id: "admin", username: "admin", organization_ids: ["org-1"] })),
      createUser, createUserToken: vi.fn(async () => "tok-2nd"),
    });
    const deps = { userId: "u-retry", email: "c@x.io", admin, adminCoder, makeUserCoder: vi.fn(() => fakeCoder()) };
    await expect(getOrCreateCoderClient(deps)).rejects.toMatchObject({ status: 503 });
    await getOrCreateCoderClient(deps);
    expect(createUser).toHaveBeenCalledTimes(2);
    expect(adminCoder.createUserToken).toHaveBeenCalledWith("cu-2nd");
  });

  it("duplicate key 가 아닌 500 은 그대로 던진다", async () => {
    const admin = { readIdentity: vi.fn(async () => null), writeIdentity: vi.fn(async (_row: any) => {}) };
    const adminCoder = fakeCoder({
      getMe: vi.fn(async () => ({ id: "admin", username: "admin", organization_ids: ["org-1"] })),
      createUser: vi.fn(async () => { throw new CoderError(500, "Internal error creating user.", "pq: connection refused"); }),
    });
    await expect(getOrCreateCoderClient({ userId: "u-500", email: "d@x.io", admin, adminCoder, makeUserCoder: vi.fn() })).rejects.toMatchObject({ status: 500 });
    expect(adminCoder.getUser).not.toHaveBeenCalled();
  });

  it("rethrows non-409 createUser errors", async () => {
    const admin = { readIdentity: vi.fn(async () => null), writeIdentity: vi.fn(async (_row: any) => {}) };
    const adminCoder = fakeCoder({
      getMe: vi.fn(async () => ({ id: "admin", username: "admin", organization_ids: ["org-1"] })),
      createUser: vi.fn(async () => { throw new CoderError(500, "boom"); }),
    });
    const makeUserCoder = vi.fn();
    await expect(getOrCreateCoderClient({ userId: "u1", email: "a@x.io", admin, adminCoder, makeUserCoder })).rejects.toMatchObject({ status: 500 });
    expect(adminCoder.getUser).not.toHaveBeenCalled();
  });
});

describe("저장된 사용자 토큰 만료 복구", () => {
  it("401을 만나면 관리자로 새 토큰을 발급해 다시 봉인·저장하고 그 토큰으로 재시도한다", async () => {
    const admin = {
      readIdentity: vi.fn(async () => ({ coder_token: seal("expired-tok"), coder_user_id: "cu-1", coder_username: "alice" })),
      writeIdentity: vi.fn(),
    };
    const adminCoder = fakeCoder({ createUserToken: vi.fn(async () => "fresh-tok") });

    let opts: any;
    const makeUserCoder = vi.fn((o: any) => { opts = o; return fakeCoder(); });

    await getOrCreateCoderClient({ userId: "u1", email: "a@x.io", admin, adminCoder, makeUserCoder });

    // 처음에는 저장된(만료된) 토큰을 쓴다
    expect(await opts.getToken()).toBe("expired-tok");
    expect(adminCoder.createUserToken).not.toHaveBeenCalled();

    // 401 통보 후에는 새 토큰을 발급받아 쓴다
    opts.onUnauthorized();
    expect(await opts.getToken()).toBe("fresh-tok");
    expect(adminCoder.createUserToken).toHaveBeenCalledWith("cu-1");

    // 새 토큰은 봉인되어 저장된다(평문 저장 금지)
    expect(admin.writeIdentity).toHaveBeenCalledOnce();
    const saved = admin.writeIdentity.mock.calls[0][0];
    expect(saved).toMatchObject({ user_id: "u1", coder_user_id: "cu-1", coder_username: "alice" });
    expect(saved.coder_token).not.toBe("fresh-tok");
    expect(unseal(saved.coder_token)).toBe("fresh-tok");
  });

  it("갱신 후 다시 호출해도 재발급을 반복하지 않는다", async () => {
    const admin = {
      readIdentity: vi.fn(async () => ({ coder_token: seal("expired-tok"), coder_user_id: "cu-1", coder_username: "alice" })),
      writeIdentity: vi.fn(),
    };
    const adminCoder = fakeCoder({ createUserToken: vi.fn(async () => "fresh-tok") });
    let opts: any;
    const makeUserCoder = vi.fn((o: any) => { opts = o; return fakeCoder(); });

    await getOrCreateCoderClient({ userId: "u1", email: "a@x.io", admin, adminCoder, makeUserCoder });
    opts.onUnauthorized();
    await opts.getToken();
    await opts.getToken();

    expect(adminCoder.createUserToken).toHaveBeenCalledOnce();
  });
});

describe("usernameFromEmail", () => {
  // Coder 사용자 이름 규칙: ^[a-zA-Z0-9]+(?:-[a-zA-Z0-9]+)*$ , 최대 32자
  const VALID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

  it("절단 뒤에도 끝이 하이픈이면 걷어낸다", () => {
    // 정규화하면 "firstname-lastname-dept-university-ac-kr" 의 32번째(인덱스 31) 글자가 `-` 가 되는 이메일
    const email = "abcdefghijklmnopqrstuvwxyzabcde.fg@x.io";
    const naive = email.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32);
    expect(naive.endsWith("-")).toBe(true); // 이 입력이 실제로 결함을 일으키는지 확인
    const name = usernameFromEmail(email);
    expect(name).toBe("abcdefghijklmnopqrstuvwxyzabcde");
    expect(name).toMatch(VALID);
  });

  it("전부 하이픈이 되는 입력은 user 로 떨어진다", () => {
    expect(usernameFromEmail("---@---.---")).toBe("user");
  });

  // 이미 만든 Coder 계정과 이름이 어긋나면 그 사람은 고아 계정을 새로 만들게 된다.
  it("전에 유효했던 이름은 이전 구현과 같은 값이다", () => {
    const old = (e: string) => e.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32) || "user";
    const emails = [
      "a@x.io", "portal-test@lab.local", "e2e-review@lab.local", "user-two@example.test", "Kim.Minsu@Lab.KR",
      "kim_minsu@lab.kr", "first.last@dept.university.ac.kr", "a".repeat(40) + "@x.io", "a".repeat(31) + "@b.c",
      "a".repeat(32) + "@b.c", "a".repeat(30) + ".@b.c", "+tag@x.io", "x@" + "y".repeat(40) + ".com",
    ];
    for (const e of emails) {
      const before = old(e);
      if (VALID.test(before)) expect(usernameFromEmail(e)).toBe(before);
      expect(usernameFromEmail(e)).toMatch(VALID);
      expect(usernameFromEmail(e).length).toBeLessThanOrEqual(32);
    }
  });
});
