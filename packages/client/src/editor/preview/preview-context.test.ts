import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  audienceOptions,
  axesFromSession,
  DEFAULT_PREVIEW_AXES,
  latestOpenSnapshot,
  localeOptions,
  previewTargetPath,
  revisionOptions,
  sessionInput,
  shareAbsoluteUrl,
  shareStateLabel,
  shareStatusSummary,
  shareTokenFromPath,
} from "./preview-context";

/**
 * D1/D2, the toolbar's pure half.
 *
 * Fails on `675702f1`: none of this existed — locale, audience and environment were URL parameters, so
 * there was nothing to translate into a session and no review link to build.
 */

describe("preview target path", () => {
  it("strips the editor's own parameters and keeps the rest", () => {
    expect(
      previewTargetPath(
        "http://yogastore.localhost:5173/products?edit=true&previewAudience=vip&locale=fr&page=2#top",
      ),
    ).toBe("/products?page=2#top");
  });

  it("keeps a plain storefront URL unchanged", () => {
    expect(previewTargetPath("http://yogastore.localhost:5173/")).toBe("/");
  });

  it("never returns a full URL: the preview is same-origin", () => {
    const target = previewTargetPath("https://shop.example/collections/all");
    expect(target.startsWith("/")).toBe(true);
    expect(target).not.toContain("shop.example");
  });
});

describe("preview axes and session", () => {
  it("shows live when there is no session, because that is what the page resolves as", () => {
    expect(axesFromSession(null)).toEqual({ environment: "live", audienceKey: null, locale: null });
    expect(axesFromSession({ active: false })).toEqual(DEFAULT_PREVIEW_AXES);
  });

  it("shows the session's own context when one is active", () => {
    expect(
      axesFromSession({
        active: true,
        environment: "preview",
        audienceKey: "vip",
        locale: "fr-FR",
      }),
    ).toEqual({ environment: "preview", audienceKey: "vip", locale: "fr-FR" });
  });

  it("sends the whole context in one request, with empty selections cleared", () => {
    expect(sessionInput({ environment: "preview", audienceKey: "", locale: "" })).toEqual({
      environment: "preview",
      audienceKey: null,
      locale: null,
    });
  });

  it("offers the audience and revision choices without inventing values", () => {
    expect(audienceOptions(["zeta", "alpha"])).toEqual([
      { value: "", label: "All visitors" },
      { value: "alpha", label: "alpha" },
      { value: "zeta", label: "zeta" },
    ]);
    expect(revisionOptions().map((option) => option.value)).toEqual(["preview", "live"]);
    expect(localeOptions(["fr", "de"], "en").map((option) => option.value)).toEqual([
      "",
      "en",
      "fr",
      "de",
    ]);
  });

  it("shares only an open changeset: a promoted one has nothing left to approve", () => {
    const snapshots = [
      { id: "old", state: "open" as const, createdAt: "2026-12-01T00:00:00Z" },
      { id: "new", state: "open" as const, createdAt: "2026-12-04T00:00:00Z" },
      { id: "gone", state: "promoted" as const, createdAt: "2026-12-05T00:00:00Z" },
    ];
    expect(latestOpenSnapshot(snapshots)?.id).toBe("new");
    expect(latestOpenSnapshot(snapshots.slice(2))).toBeNull();
    expect(latestOpenSnapshot([])).toBeNull();
  });
});

describe("review links", () => {
  it("builds the reviewer's absolute URL from the browser origin", () => {
    expect(shareAbsoluteUrl("https://shop.example", "/api/preview/share/tok.abc")).toBe(
      "https://shop.example/api/preview/share/tok.abc",
    );
  });

  it("reads the opaque token back for the status call", () => {
    expect(shareTokenFromPath("/api/preview/share/abc.DEF")).toBe("abc.DEF");
    expect(shareTokenFromPath("/")).toBeNull();
    // The create response never carries a trailing segment, but a query must not become part of the token.
    expect(shareTokenFromPath("/api/preview/share/tok.abc?x=1")).toBe("tok.abc");
  });

  it("says stale out loud instead of showing a bare approved", () => {
    expect(shareStateLabel("pending")).toBe("Waiting for review");
    expect(
      shareStatusSummary({
        shareId: "s",
        state: "approved",
        stale: true,
        expiresAt: "2026-12-19T00:00:00Z",
        snapshotId: "snap",
        audienceKey: null,
        locale: null,
        decision: "approved",
        decidedAt: "2026-12-05T00:00:00Z",
      }),
    ).toMatch(/stale/);
    expect(shareStatusSummary(null)).toBe("No review link yet");
  });
});

describe("the toolbar is wired to the session, not the URL", () => {
  const bar = readFileSync(
    new URL("../components/canvas/EditorCanvasPreviewBar.tsx", import.meta.url),
    "utf8",
  );
  const api = readFileSync(new URL("./preview-api.ts", import.meta.url), "utf8");

  it("renders the three selectors from the signed view context", () => {
    expect(bar).toMatch(/usePreviewContext/);
    expect(bar).toContain("Locale");
    expect(bar).toContain("Audience");
    expect(bar).toContain("Revision");
    // The old path read the parameter from the URL; the toolbar must not.
    expect(bar).not.toMatch(/previewAudience/);
  });

  it("uses the contract's route table instead of hand-spelled paths", () => {
    expect(api).toMatch(/previewRoutes\.session/);
    expect(api).toMatch(/previewRoutes\.createShare/);
    expect(api).not.toMatch(/"\/api\//);
  });
});
