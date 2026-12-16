import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import {
  isWorkflowToken,
  signWorkflowToken,
  verifyWorkflowToken,
  WORKFLOW_TOKEN_DEFAULT_TTL_MS,
  WORKFLOW_TOKEN_PREFIX,
} from "./token";

/**
 * The scoped-token envelope, on its own (A3).
 *
 * The service tests cover the *authorization* decision (row, revocation, tenant, scope); this file covers the
 * envelope's own guarantees, because a signature bug is the one failure the whole credential model rests on.
 */

const base = {
  orgId: "org-1",
  workflowId: "order-thanks",
  scopes: ["start", "deliver", "read"] as const,
};

describe("workflow token envelope", () => {
  beforeEach(() => {
    // Both, every time: a stray value from another suite would make the fallback and precedence cases pass vacuously.
    delete process.env.WORKFLOW_TOKEN_SECRET;
    delete process.env.AUTH_SECRET;
  });

  it("signs and verifies, carrying tenant, workflow, scopes and expiry", () => {
    const now = Date.parse("2026-12-05T10:00:00.000Z");
    const { token, claims } = signWorkflowToken(base, now);

    expect(token.startsWith(WORKFLOW_TOKEN_PREFIX)).toBe(true);
    expect(isWorkflowToken(token)).toBe(true);
    expect(claims.orgId).toBe("org-1");
    expect(claims.workflowId).toBe("order-thanks");
    expect(claims.scopes).toEqual(["start", "deliver", "read"]);
    expect(claims.expiresAt).toBe(now + WORKFLOW_TOKEN_DEFAULT_TTL_MS);

    const verified = verifyWorkflowToken(token, now + 1000);
    expect(verified.ok).toBe(true);
    if (verified.ok) {
      expect(verified.claims.id).toBe(claims.id);
      expect(verified.claims.workflowId).toBe("order-thanks");
    }
  });

  it("refuses a tampered payload: the signature covers the claims", () => {
    const { token } = signWorkflowToken(base);
    const [prefix, rest] = [
      token.slice(0, WORKFLOW_TOKEN_PREFIX.length),
      token.slice(WORKFLOW_TOKEN_PREFIX.length),
    ];
    const [body, signature] = rest.split(".");
    const decoded = JSON.parse(Buffer.from(body ?? "", "base64url").toString("utf8")) as Record<
      string,
      unknown
    >;
    // Widen the tenant or the workflow without re-signing: the classic privilege-escalation attempt.
    const forged = Buffer.from(
      JSON.stringify({ ...decoded, w: "someone-elses-workflow" }),
    ).toString("base64url");
    const verdict = verifyWorkflowToken(`${prefix}${forged}.${signature}`);
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.reason).toBe("signature");
  });

  it("refuses a tampered signature", () => {
    const { token } = signWorkflowToken(base);
    const flipped = `${token.slice(0, -1)}${token.endsWith("A") ? "B" : "A"}`;
    const verdict = verifyWorkflowToken(flipped);
    expect(verdict.ok).toBe(false);
  });

  it("refuses an expired envelope", () => {
    const now = Date.parse("2026-12-05T10:00:00.000Z");
    const { token } = signWorkflowToken({ ...base, expiresAt: now + 60_000 }, now);
    expect(verifyWorkflowToken(token, now + 59_000).ok).toBe(true);
    const verdict = verifyWorkflowToken(token, now + 61_000);
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.reason).toBe("expired");
  });

  it("refuses malformed values without throwing", () => {
    for (const value of [
      "",
      "nnwf_",
      `${WORKFLOW_TOKEN_PREFIX}nodot`,
      `${WORKFLOW_TOKEN_PREFIX}.signature`,
      "not-a-token",
      `bearer_${WORKFLOW_TOKEN_PREFIX}abc.def`,
    ]) {
      const verdict = verifyWorkflowToken(value);
      expect(verdict.ok).toBe(false);
      if (!verdict.ok) expect(verdict.reason).toBe("malformed");
    }
    expect(isWorkflowToken(null)).toBe(false);
    expect(isWorkflowToken(undefined)).toBe(false);
  });

  it("refuses a signed envelope whose claim set is the wrong shape", () => {
    // A payload signed by us but unreadable as a credential (a future version change) must be refused, not trusted.
    const encoded = Buffer.from(
      JSON.stringify({
        v: 2,
        o: "org-1",
        w: "order-thanks",
        s: ["start"],
        j: "id",
        exp: Date.now() + 1000,
      }),
    ).toString("base64url");
    const signature = createHmac("sha256", "dev-workflow-token-secret-do-not-use-in-production")
      .update(encoded)
      .digest("base64url");
    const verdict = verifyWorkflowToken(`${WORKFLOW_TOKEN_PREFIX}${encoded}.${signature}`);
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.reason).toBe("malformed");
  });

  it("refuses an envelope minted for another audience, even when it is correctly signed", () => {
    // The audience claim is what makes this a *workflow* credential rather than a value our key happened to sign.
    const encoded = Buffer.from(
      JSON.stringify({
        v: 1,
        aud: "preview",
        o: "org-1",
        w: "order-thanks",
        s: ["start"],
        j: "id",
        exp: Date.now() + 1000,
      }),
    ).toString("base64url");
    const signature = createHmac("sha256", "dev-workflow-token-secret-do-not-use-in-production")
      .update(encoded)
      .digest("base64url");
    const verdict = verifyWorkflowToken(`${WORKFLOW_TOKEN_PREFIX}${encoded}.${signature}`);
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.reason).toBe("malformed");
  });

  it("refuses to mint a credential with no tenant, no workflow or no verb", () => {
    expect(() => signWorkflowToken({ ...base, orgId: "" })).toThrow(/tenant/);
    expect(() => signWorkflowToken({ ...base, workflowId: "" })).toThrow(/workflow/);
    expect(() => signWorkflowToken({ ...base, scopes: [] })).toThrow(/scope/);
  });

  it("prefers WORKFLOW_TOKEN_SECRET over AUTH_SECRET, and falls back to AUTH_SECRET when it is unset", () => {
    const now = Date.now();
    // Fallback: with only AUTH_SECRET set, a token signed there verifies while the same env is in force...
    process.env.AUTH_SECRET = "auth-secret";
    const fallback = signWorkflowToken(base, now);
    expect(verifyWorkflowToken(fallback.token, now).ok).toBe(true);

    // ...and once WORKFLOW_TOKEN_SECRET exists it wins: the AUTH_SECRET-signed value no longer verifies.
    process.env.WORKFLOW_TOKEN_SECRET = "workflow-secret";
    const verdict = verifyWorkflowToken(fallback.token, now);
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.reason).toBe("signature");

    // A token signed under the preferred secret verifies under it.
    const preferred = signWorkflowToken(base, now);
    expect(verifyWorkflowToken(preferred.token, now).ok).toBe(true);

    delete process.env.WORKFLOW_TOKEN_SECRET;
    delete process.env.AUTH_SECRET;
  });

  it("does not sign with the committed development secret in production", () => {
    process.env.NODE_ENV = "production";
    try {
      expect(() => signWorkflowToken(base)).toThrow(/WORKFLOW_TOKEN_SECRET/);
    } finally {
      process.env.NODE_ENV = "test";
    }
  });
});
