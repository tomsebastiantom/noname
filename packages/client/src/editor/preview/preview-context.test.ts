import { readFileSync } from "node:fs";
import { visualEditorShellLabels as labels } from "@noname/layout-defaults";
import { describe, expect, it } from "vitest";
import {
  audienceOptions,
  axesFromSession,
  changesetOptions,
  DEFAULT_PREVIEW_AXES,
  editorUrlWithoutPreviewParams,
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

  it("keeps the editor in edit mode while dropping the preview overrides", () => {
    // This is the URL the toolbar navigates to after changing an axis or exiting: `?previewAudience=`
    // outranks the session, so leaving it behind would silently keep the old audience active.
    expect(
      editorUrlWithoutPreviewParams(
        "http://yogastore.localhost:5173/products?edit=true&previewAudience=vip&locale=fr&page=2",
      ),
    ).toBe("/products?edit=true&page=2");
  });
});

describe("preview axes and session", () => {
  it("shows live when there is no session, because that is what the page resolves as", () => {
    expect(axesFromSession(null)).toEqual({
      environment: "live",
      snapshotId: null,
      audienceKey: null,
      locale: null,
    });
    expect(axesFromSession({ active: false })).toEqual(DEFAULT_PREVIEW_AXES);
  });

  it("shows the session's own context when one is active", () => {
    expect(
      axesFromSession({
        active: true,
        environment: "preview",
        snapshotId: "snap-1",
        audienceKey: "vip",
        locale: "fr-FR",
      }),
    ).toEqual({
      environment: "preview",
      snapshotId: "snap-1",
      audienceKey: "vip",
      locale: "fr-FR",
    });
  });

  it("sends the whole context in one request, with empty selections cleared", () => {
    expect(
      sessionInput({
        environment: "preview",
        snapshotId: "",
        audienceKey: "",
        locale: "",
      }),
    ).toEqual({
      environment: "preview",
      snapshotId: null,
      audienceKey: null,
      locale: null,
    });
  });

  it("keeps a signed page draft while changing another preview axis", () => {
    const pageDraft = {
      runId: "run-1",
      path: "/community-pottery-studio",
      locale: "en-US",
      layoutRef: "community-pottery-studio",
      contentRef: "product:content-1",
    };
    const axes = axesFromSession({
      active: true,
      environment: "live",
      snapshotId: null,
      audienceKey: null,
      locale: "en-US",
      pageDraft,
    });
    expect(axes.pageDraft).toEqual(pageDraft);
    expect(sessionInput({ ...axes, locale: "fr-FR" })).toMatchObject({
      locale: "fr-FR",
      pageDraft,
    });
  });

  it("offers the audience, revision and changeset choices without inventing values", () => {
    expect(audienceOptions(["zeta", "alpha"], labels)).toEqual([
      { value: "", label: "All visitors" },
      { value: "alpha", label: "alpha" },
      { value: "zeta", label: "zeta" },
    ]);
    expect(revisionOptions(labels).map((option) => option.value)).toEqual(["preview", "live"]);
    expect(localeOptions(["fr", "de"], "en", labels).map((option) => option.value)).toEqual([
      "",
      "en",
      "fr",
      "de",
    ]);
    // Only open changesets can be approved; the empty choice is explicit, never "pick one for me".
    expect(
      changesetOptions(
        [
          { id: "old", label: "Old", state: "open", createdAt: "2026-12-01T00:00:00Z" },
          { id: "gone", label: "Gone", state: "promoted", createdAt: "2026-12-04T00:00:00Z" },
          { id: "new", label: "New", state: "open", createdAt: "2026-12-03T00:00:00Z" },
        ],
        labels,
      ),
    ).toEqual([
      { value: "", label: "No changeset chosen" },
      { value: "new", label: "New" },
      { value: "old", label: "Old" },
    ]);
    expect(changesetOptions([], labels)).toEqual([{ value: "", label: "No open changeset" }]);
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

  it("says why a share without a changeset is refused", () => {
    expect(labels.previewShareNeedsChangesetMessage).toMatch(/changeset/);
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
    expect(shareStateLabel("pending", labels)).toBe("Waiting for review");
    expect(
      shareStatusSummary(
        {
          shareId: "s",
          state: "approved",
          stale: true,
          expiresAt: "2026-12-19T00:00:00Z",
          snapshotId: "snap",
          audienceKey: null,
          locale: null,
          decision: "approved",
          decidedAt: "2026-12-05T00:00:00Z",
        },
        labels,
      ),
    ).toMatch(/stale/);
    expect(shareStatusSummary(null, labels)).toBe("No review link yet");
  });
});

describe("the toolbar is wired to the session, not the URL", () => {
  const bar = readFileSync(
    new URL("../components/canvas/EditorCanvasPreviewBar.tsx", import.meta.url),
    "utf8",
  );
  const api = readFileSync(new URL("./preview-api.ts", import.meta.url), "utf8");

  it("renders the selectors from the signed view context", () => {
    expect(bar).toMatch(/usePreviewContext/);
    expect(bar).toContain("labels.previewLocaleLabel");
    expect(bar).toContain("labels.previewAudienceLabel");
    expect(bar).toContain("labels.previewRevisionLabel");
    expect(bar).toContain("labels.previewChangesetLabel");
    // The old path read the parameter from the URL; the toolbar must not.
    expect(bar).not.toMatch(/previewAudience=/);
    // Revocation is a product path, not an OPS note.
    expect(bar).toContain("labels.previewRevokeShareLabel");
  });

  it("uses the contract's route table instead of hand-spelled paths", () => {
    expect(api).toMatch(/previewRoutes\.session/);
    expect(api).toMatch(/previewRoutes\.createShare/);
    expect(api).toMatch(/previewRoutes\.shareRevoke/);
    expect(api).not.toMatch(/"\/api\//);
  });
});
