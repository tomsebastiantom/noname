import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PREVIEW_SESSION_TTL_MS, signPreviewSession, verifyPreviewSession } from "./token";

const ENV_KEYS = ["NODE_ENV", "PREVIEW_SESSION_SECRET", "AUTH_SECRET"] as const;

const saved: Record<string, string | undefined> = {};

function clearSecrets(): void {
  for (const key of ENV_KEYS) delete process.env[key];
}

describe("preview session signing secret", () => {
  beforeEach(() => {
    for (const key of ENV_KEYS) saved[key] = process.env[key];
    clearSecrets();
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      const value = saved[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it("throws in production when neither PREVIEW_SESSION_SECRET nor AUTH_SECRET is set", () => {
    process.env.NODE_ENV = "production";

    let message = "";
    try {
      signPreviewSession({ orgId: "org-1" });
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toMatch(/PREVIEW_SESSION_SECRET/);
    expect(message).toMatch(/AUTH_SECRET/);
    // It must refuse, not fall back to a value anyone can read from this repository.
    expect(message).not.toContain("dev-preview-session-secret");
  });

  it("refuses to verify in production without a secret instead of accepting the dev key", () => {
    process.env.NODE_ENV = "production";
    expect(() => verifyPreviewSession("payload.signature")).toThrowError(/PREVIEW_SESSION_SECRET/);
  });

  it("treats whitespace-only secrets as unset in production", () => {
    process.env.NODE_ENV = "production";
    process.env.PREVIEW_SESSION_SECRET = "   ";
    process.env.AUTH_SECRET = "\t";
    expect(() => signPreviewSession({ orgId: "org-1" })).toThrowError(/required in production/);
  });

  it("signs and verifies in production with PREVIEW_SESSION_SECRET", () => {
    process.env.NODE_ENV = "production";
    process.env.PREVIEW_SESSION_SECRET = "dedicated-preview-secret";

    const now = 1_700_000_000_000;
    const { token, expiresAt } = signPreviewSession({ orgId: "org-1", snapshotId: "snap-1" }, now);
    expect(token).toMatch(/^[^.]+\.[^.]+$/);
    expect(expiresAt.getTime()).toBe(now + PREVIEW_SESSION_TTL_MS);
    expect(verifyPreviewSession(token, now)).toMatchObject({
      orgId: "org-1",
      snapshotId: "snap-1",
    });
  });

  it("keeps AUTH_SECRET as the fallback when PREVIEW_SESSION_SECRET is absent", () => {
    process.env.NODE_ENV = "production";
    process.env.AUTH_SECRET = "shared-auth-secret";

    const { token } = signPreviewSession({ orgId: "org-2" });
    expect(verifyPreviewSession(token)).toMatchObject({ orgId: "org-2", snapshotId: null });
  });

  it("produces a token the dev literal cannot forge in production", () => {
    process.env.NODE_ENV = "development";
    const { token: devToken } = signPreviewSession({ orgId: "org-victim" });

    process.env.NODE_ENV = "production";
    process.env.PREVIEW_SESSION_SECRET = "dedicated-preview-secret";
    // The same payload signed with the repo-known dev key must not verify.
    expect(verifyPreviewSession(devToken)).toBeNull();
  });

  it("still signs with the stable development value when no secret is configured", () => {
    process.env.NODE_ENV = "development";

    const { token } = signPreviewSession({ orgId: "org-dev", snapshotId: null });
    expect(verifyPreviewSession(token)).toMatchObject({ orgId: "org-dev", snapshotId: null });

    // Stable across calls/restarts: a second sign of the same payload+time yields the same token.
    expect(signPreviewSession({ orgId: "org-dev" }, 1_700_000_000_000).token).toBe(
      signPreviewSession({ orgId: "org-dev" }, 1_700_000_000_000).token,
    );
  });

  it("signs in development even when NODE_ENV is unset (local scripts, tests)", () => {
    const { token } = signPreviewSession({ orgId: "org-unset" });
    expect(verifyPreviewSession(token)).toMatchObject({ orgId: "org-unset" });
  });
});
