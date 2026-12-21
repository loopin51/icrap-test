import { describe, it, expect, beforeAll } from "vitest";
import { randomBytes } from "node:crypto";

beforeAll(() => { process.env.PORTAL_TOKEN_ENC_KEY = randomBytes(32).toString("base64"); });

describe("crypto seal/unseal", () => {
  it("round-trips a token", async () => {
    const { seal, unseal } = await import("@/lib/crypto");
    const secret = "coder-session-token-abc123";
    const sealed = seal(secret);
    expect(sealed).not.toContain(secret);
    expect(unseal(sealed)).toBe(secret);
  });

  it("produces different ciphertext each call (random IV)", async () => {
    const { seal } = await import("@/lib/crypto");
    expect(seal("same")).not.toBe(seal("same"));
  });

  it("rejects tampered ciphertext", async () => {
    const { seal, unseal } = await import("@/lib/crypto");
    const sealed = seal("secret");
    const bad = sealed.slice(0, -4) + "AAAA";
    expect(() => unseal(bad)).toThrow();
  });
});
