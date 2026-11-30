import { describe, expect, it } from "vitest";
import {
  HMAC_IDENTITY_MAX_SKEW_SECONDS,
  signHmacIdentity,
  verifyHmacIdentity,
} from "./hmac-identity";

const secret = "test-worker-secret";
const identity = { orgId: "org-1", userId: "user-1", role: "admin" };
const now = 1_800_000_000;

describe("edge identity HMAC", () => {
  it("signs an identity that verifies inside the window", async () => {
    const headers = await signHmacIdentity(identity, secret, { issuedAtSeconds: now });

    expect(headers["x-auth-iat"]).toBe(String(now));
    await expect(
      verifyHmacIdentity(identity, headers["x-auth-hmac"]!, headers["x-auth-iat"], secret, {
        nowSeconds: now + 30,
      }),
    ).resolves.toEqual({ ok: true });
  });

  it("rejects a replayed signature outside the window", async () => {
    const headers = await signHmacIdentity(identity, secret, { issuedAtSeconds: now });

    // This is the case the old payload could not catch: the headers were valid forever.
    await expect(
      verifyHmacIdentity(identity, headers["x-auth-hmac"]!, headers["x-auth-iat"], secret, {
        nowSeconds: now + HMAC_IDENTITY_MAX_SKEW_SECONDS + 1,
      }),
    ).resolves.toEqual({ ok: false, reason: "stale" });
  });

  it("rejects a signature with no timestamp instead of treating it as legacy-valid", async () => {
    const headers = await signHmacIdentity(identity, secret, { issuedAtSeconds: now });

    await expect(
      verifyHmacIdentity(identity, headers["x-auth-hmac"]!, undefined, secret, { nowSeconds: now }),
    ).resolves.toEqual({ ok: false, reason: "malformed" });
  });

  it("rejects a tampered identity", async () => {
    const headers = await signHmacIdentity(identity, secret, { issuedAtSeconds: now });

    await expect(
      verifyHmacIdentity(
        { ...identity, role: "service" },
        headers["x-auth-hmac"]!,
        headers["x-auth-iat"],
        secret,
        {
          nowSeconds: now,
        },
      ),
    ).resolves.toEqual({ ok: false, reason: "mismatch" });
  });

  it("refuses to sign without a secret", async () => {
    await expect(signHmacIdentity(identity, "")).rejects.toThrow(/without a secret/);
  });
});
