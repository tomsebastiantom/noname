import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  openReviewShare,
  PREVIEW_SESSION_TTL_MS,
  signPreviewSession,
  signReviewShare,
  verifyPreviewSession,
  verifyReviewShare,
} from "./token";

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

  it("round-trips the creator's page draft and keeps old sessions draft-free", () => {
    const pageDraft = {
      runId: "run-1",
      path: "/community-pottery-studio",
      locale: "en-US",
      layoutRef: "community-pottery-studio",
      contentRef: "product:content-1",
    };
    const { token } = signPreviewSession({ orgId: "org-1", pageDraft });
    expect(verifyPreviewSession(token)?.pageDraft).toEqual(pageDraft);
    const plain = signPreviewSession({ orgId: "org-1" });
    expect(verifyPreviewSession(plain.token)?.pageDraft).toBeNull();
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

describe("preview view context signing (D1)", () => {
  const secret = { PREVIEW_SESSION_SECRET: "view-context-secret" };

  beforeEach(() => {
    process.env.NODE_ENV = "development";
    process.env.PREVIEW_SESSION_SECRET = secret.PREVIEW_SESSION_SECRET;
  });

  afterEach(() => {
    delete process.env.PREVIEW_SESSION_SECRET;
    delete process.env.NODE_ENV;
  });

  it("carries locale, audience, environment and snapshot together", () => {
    // Fails on 675702f1: the payload had only orgId and snapshotId, so a token could not describe a view.
    const { token } = signPreviewSession({
      orgId: "org-1",
      environment: "preview",
      snapshotId: "snap-1",
      audienceKey: "vip",
      locale: "fr-FR",
      shareId: "share-abc",
    });
    expect(verifyPreviewSession(token)).toMatchObject({
      orgId: "org-1",
      environment: "preview",
      snapshotId: "snap-1",
      audienceKey: "vip",
      locale: "fr-FR",
      shareId: "share-abc",
    });
  });

  it("distinguishes an editor's preview from a reviewer's share-derived one", () => {
    const editor = signPreviewSession({ orgId: "org-1", audienceKey: "vip" }).token;
    expect(verifyPreviewSession(editor)?.shareId).toBeNull();
    const reviewer = signPreviewSession({
      orgId: "org-1",
      audienceKey: "vip",
      shareId: "share-1",
    }).token;
    expect(verifyPreviewSession(reviewer)?.shareId).toBe("share-1");
  });

  it("defaults a legacy token (no new fields) to the preview environment and empty axes", () => {
    // A cookie minted before the view context existed must keep working, as a preview session.
    const legacy = Buffer.from(
      JSON.stringify({ orgId: "org-legacy", snapshotId: null, exp: Date.now() + 60_000 }),
    ).toString("base64url");
    const signature = createHmac("sha256", secret.PREVIEW_SESSION_SECRET)
      .update(legacy)
      .digest("base64url");

    expect(verifyPreviewSession(`${legacy}.${signature}`)).toMatchObject({
      orgId: "org-legacy",
      environment: "preview",
      audienceKey: null,
      locale: null,
      shareId: null,
    });
  });

  it("refuses an unknown environment instead of guessing", () => {
    const body = Buffer.from(
      JSON.stringify({
        orgId: "org-1",
        environment: "draft",
        snapshotId: null,
        audienceKey: null,
        locale: null,
        exp: Date.now() + 60_000,
      }),
    ).toString("base64url");
    const signature = createHmac("sha256", secret.PREVIEW_SESSION_SECRET)
      .update(body)
      .digest("base64url");

    expect(verifyPreviewSession(`${body}.${signature}`)).toBeNull();
  });

  it("signs a review share envelope that survives the round trip and separates expiry", () => {
    const now = 1_700_000_000_000;
    const token = signReviewShare({ orgId: "org-1", shareId: "share-abc", expiresAt: now + 1_000 });
    expect(verifyReviewShare(token, now)).toEqual({
      orgId: "org-1",
      shareId: "share-abc",
      expiresAt: now + 1_000,
    });
    // Expiry is reported, not hidden: the route answers 410 for it and 404 for a bad signature.
    expect(openReviewShare(token, now + 2_000)).toMatchObject({ expired: true });
    expect(verifyReviewShare(token, now + 2_000)).toBeNull();
  });

  it("cannot be replayed under a different secret", () => {
    const token = signReviewShare({
      orgId: "org-1",
      shareId: "share-abc",
      expiresAt: Date.now() + 1_000,
    });
    process.env.PREVIEW_SESSION_SECRET = "another-secret";
    expect(verifyReviewShare(token)).toBeNull();
  });
});
