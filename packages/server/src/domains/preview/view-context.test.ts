import { describe, expect, it } from "vitest";
import type { PreviewSessionClaims } from "./token";
import {
  canonicalLocale,
  canonicalSnapshotId,
  previewSchemaOptions,
  resolvePreviewRequest,
  viewContextFromSession,
} from "./view-context";

/**
 * D1: the view-context precedence rule.
 *
 * Every case here fails on `675702f1` in the same way — the commit had no session-borne axes at all, so
 * `?previewAudience=` and `?locale=` were the only inputs and an internal link dropped both.
 */

const SNAPSHOT = "7f9ecf82-e3be-4fca-a3e7-4ccae491a530";

function session(overrides: Partial<PreviewSessionClaims> = {}): PreviewSessionClaims {
  return {
    orgId: "org-1",
    environment: "preview",
    snapshotId: SNAPSHOT,
    audienceKey: null,
    locale: null,
    shareId: null,
    pageDraft: null,
    exp: Date.now() + 60_000,
    ...overrides,
  };
}

function resolve(
  input: Partial<Parameters<typeof resolvePreviewRequest>[0]> & {
    session?: PreviewSessionClaims | null;
  } = {},
) {
  return resolvePreviewRequest({
    session: input.session ?? null,
    orgId: input.orgId ?? "org-1",
    requestedAudienceKey: input.requestedAudienceKey ?? null,
    requestedLocale: input.requestedLocale ?? null,
    canPreviewAudience: input.canPreviewAudience ?? false,
  });
}

describe("preview view context", () => {
  it("applies the session's audience and locale with no query string at all", () => {
    // The defect: a link into the preview lost the axes. Now the cookie is enough.
    const view = resolve({
      session: session({ audienceKey: "vip", locale: "fr" }),
      canPreviewAudience: true,
    });
    expect(view).toMatchObject({
      environment: "preview",
      audienceKey: "vip",
      locale: "fr",
      snapshotId: SNAPSHOT,
      audienceRefused: false,
    });
    expect(previewSchemaOptions(view)).toEqual({
      locale: "fr",
      preview: { audienceKey: "vip" },
      previewEnvironment: "preview",
      previewSnapshotId: SNAPSHOT,
    });
  });

  it("lets an explicit query win per axis", () => {
    const view = resolve({
      session: session({ audienceKey: "vip", locale: "fr" }),
      requestedAudienceKey: "repeat-buyers",
      requestedLocale: "de-DE",
      canPreviewAudience: true,
    });
    expect(view.audienceKey).toBe("repeat-buyers");
    expect(view.locale).toBe("de-DE");
  });

  it("carries a signed page draft into the edge options, and only when the session has one", () => {
    const pageDraft = {
      runId: "run-1",
      path: "/community-pottery-studio",
      locale: "en-US",
      layoutRef: "community-pottery-studio",
      contentRef: "product:content-1",
    };
    const view = resolve({
      session: session({ environment: "live", pageDraft }),
    });
    expect(view.pageDraft).toEqual(pageDraft);
    expect(previewSchemaOptions(view)).toMatchObject({ previewPageDraft: pageDraft });
    expect(previewSchemaOptions(resolve())).not.toHaveProperty("previewPageDraft");
  });

  it("refuses an audience request from a caller without tenant:manage", () => {
    // Authorization is server-side: the route turns this into a 403 before the service is reached.
    const view = resolve({
      session: session({ audienceKey: "vip" }),
      requestedAudienceKey: "someone-else",
      canPreviewAudience: false,
    });
    expect(view.audienceRefused).toBe(true);
    expect(view.audienceKey).toBeNull();
  });

  it("drops a session audience the caller may no longer preview, without failing the page", () => {
    const view = resolve({ session: session({ audienceKey: "vip" }), canPreviewAudience: false });
    expect(view.audienceRefused).toBe(false);
    expect(view.audienceKey).toBeNull();
    // The rest of the context still applies: losing tenant:manage must not hide their own preview.
    expect(view.environment).toBe("preview");
  });

  it("honours a share-derived session's audience without tenant:manage (P1-A)", () => {
    // The review link's audience was authorized once, at share creation. An anonymous reviewer holds no
    // permission at all, so re-checking it here would render the default while the page names the audience.
    const view = resolve({
      session: session({ audienceKey: "vip", shareId: "share-abc" }),
      canPreviewAudience: false,
    });
    expect(view.audienceKey).toBe("vip");
    expect(previewSchemaOptions(view).preview).toEqual({ audienceKey: "vip" });
  });

  it("still refuses an explicit query audience from an anonymous caller holding a share cookie", () => {
    // The share authorizes its own audience, not an arbitrary one: a reviewer must not be able to ask for
    // another audience by editing the URL.
    const view = resolve({
      session: session({ audienceKey: "vip", shareId: "share-abc" }),
      requestedAudienceKey: "someone-else",
      canPreviewAudience: false,
    });
    expect(view.audienceRefused).toBe(true);
    expect(view.audienceKey).toBeNull();
  });

  it("treats live as a real revision: no preview environment, no snapshot", () => {
    const view = resolve({ session: session({ environment: "live", locale: "en-GB" }) });
    expect(view.environment).toBe("live");
    expect(view.snapshotId).toBeNull();
    expect(previewSchemaOptions(view)).toEqual({ locale: "en-GB", preview: null });
  });

  it("ignores a session issued for another org", () => {
    const view = resolve({ session: session({ orgId: "org-2" }), orgId: "org-1" });
    expect(view).toMatchObject({
      environment: "live",
      snapshotId: null,
      audienceKey: null,
      locale: null,
    });
    expect(viewContextFromSession(null, "org-1").environment).toBe("live");
  });

  it("does not let a malformed query audience through", () => {
    // The route rejects the shape with 400 first; the resolver must not be a weaker second validator that
    // passes it to the service if a future caller skips that check.
    const view = resolve({
      session: null,
      requestedAudienceKey: "Not A Key",
      canPreviewAudience: true,
    });
    expect(view.audienceKey).toBeNull();
    expect(view.audienceRefused).toBe(true);
  });

  it("flags a malformed explicit locale so the route can answer 400, like the mint does", () => {
    const view = resolve({ session: session({ locale: "fr" }), requestedLocale: "not a locale" });
    expect(view.localeInvalid).toBe(true);
    expect(view.locale).toBeNull();
    // A malformed value must not fall back to the session's locale silently: the caller asked for
    // something and got a different answer, which is the bug this flag exists to prevent.
    expect(resolve({ session: null, requestedLocale: "fr" }).localeInvalid).toBe(false);
  });

  it("ignores a query locale for an anonymous visitor and honors the signed session's locale", () => {
    expect(resolve({ session: null, requestedLocale: "fr" }).locale).toBeNull();
    expect(resolve({ session: session({ locale: "fr" }), requestedLocale: "de-DE" }).locale).toBe(
      "de-DE",
    );
  });

  it("canonicalizes locales and rejects snapshot ids that are not uuids", () => {
    expect(canonicalLocale("fr-fr")).toBe("fr-FR");
    expect(canonicalLocale("")).toBeNull();
    expect(canonicalSnapshotId(SNAPSHOT)).toBe(SNAPSHOT);
    expect(canonicalSnapshotId("snap-1")).toBeNull();
  });
});
