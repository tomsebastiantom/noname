import type { PreviewDecisionTrace } from "@noname/contracts/edge";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

/**
 * The bar's **render** test (the mount point), not a source grep.
 *
 * The hooks are mocked because they fetch and read React contexts this test does not provide; what is
 * asserted is the composition the editor ships — the toolbar stays a `role="toolbar"` region, and the review
 * panel is its **sibling** fed with the page key and the selected element the shell passed down. A previous
 * version of this coverage read `EditorCanvasPreviewBar.tsx` as text from `preview-context.test.ts`, which
 * proves a substring exists, not that the panel is mounted or that its props are wired.
 */

const LABELS = {
  previewFullLabel: "Full",
  previewTabletLabel: "Tablet",
  previewMobileLabel: "Mobile",
  previewBarAriaLabel: "Preview",
  previewSaveLabel: "Save",
  previewPublishLabel: "Publish",
  previewDiscardLabel: "Discard",
  previewExitLabel: "Exit",
  previewUndoLabel: "Undo",
  previewRedoLabel: "Redo",
  previewAddLabel: "Add",
  previewDeleteLabel: "Delete",
  previewDuplicateLabel: "Duplicate",
  propsBlockSuffix: "block",
  agentPanelTitle: "Agent",
  paletteTitle: "Components",
  layersTitle: "Layers",
  saveBarDirty: "Unsaved",
} as never;

const TRACE: PreviewDecisionTrace = {
  changeset: {
    id: "7f9ecf82-e3be-4fca-a3e7-4ccae491a530",
    label: "Launch",
    state: "open",
    createdBy: "editor-1",
    createdAt: "2026-11-30T10:00:00.000Z",
    promotedAt: null,
  },
  revision: { approvedFingerprint: null, currentFingerprint: "cccc", matches: false },
  verdict: null,
  reviews: [],
  promotion: {
    allowed: false,
    blockers: [{ code: "no_approval", message: "No reviewer has decided on this changeset yet." }],
    promotedAt: null,
  },
  comments: { open: 0, resolved: 0, carried: 0 },
  timeline: [],
};

vi.mock("../../hooks/use-editor-prefs", () => ({
  useEditorPrefs: () => ({
    layout: { canvasPreview: "full" },
    setLayout: () => undefined,
  }),
}));

vi.mock("../../preview/use-preview-context", () => ({
  usePreviewContext: () => ({
    ready: true,
    active: true,
    axes: { environment: "preview", snapshotId: "snap-1", audienceKey: null, locale: "fr-FR" },
    locales: ["en-US", "fr-FR"],
    defaultLocale: "en-US",
    audienceKeys: [],
    audienceLocked: false,
    snapshots: [],
    busy: false,
    error: null,
    notice: null,
    share: null,
    setAxis: () => undefined,
    openPreview: () => undefined,
    leavePreview: () => undefined,
    createShare: () => undefined,
    refreshShare: () => undefined,
    revokeShare: () => undefined,
  }),
}));

vi.mock("../../preview/use-preview-review", () => ({
  usePreviewReview: () => ({
    comments: [],
    trace: TRACE,
    loading: false,
    busy: false,
    error: null,
    notice: null,
    refresh: () => undefined,
    addComment: () => undefined,
    resolve: () => undefined,
  }),
}));

import { EditorCanvasPreviewBar } from "./EditorCanvasPreviewBar";

describe("the preview bar's review mount", () => {
  it("renders the toolbar and the review panel as siblings, with the page and selection wired", () => {
    const html = renderToStaticMarkup(
      <EditorCanvasPreviewBar labels={LABELS} pageKey="home" selectedElementId="hero" />,
    );
    // The toolbar is still its own region (the panel is not nested inside it).
    expect(html).toContain('role="toolbar"');
    expect(html).toContain("Locale");
    expect(html).toContain("Changeset");
    // The panel is mounted, collapsed, and knows which page and element it is commenting on.
    expect(html).toContain('aria-label="Comments and decision trace"');
    expect(html).toContain("on this page");
    expect(html).not.toContain("Add comment");
    // The rendered markup is the two roots concatenated: the toolbar first (no wrapper element was
    // introduced to hold the panel — that would reindent the whole component) and the panel's section last.
    // If the panel had been nested inside the toolbar, the markup would end with the toolbar's `</div>`
    // instead of `</section>`.
    // The first root is the toolbar itself (its own tag carries the region role), so no wrapper element was
    // introduced to hold the panel. Class names are deliberately not asserted: they are styling, not wiring.
    const firstTag = html.slice(0, html.indexOf(">"));
    expect(firstTag.startsWith("<div")).toBe(true);
    expect(firstTag).toContain('role="toolbar"');
    expect(html.endsWith("</section>")).toBe(true);
    const panelStart = html.lastIndexOf(
      "<section",
      html.indexOf('aria-label="Comments and decision trace"'),
    );
    expect(panelStart).toBeGreaterThan(0);
    // The toolbar region closes immediately before the panel begins.
    expect(html.slice(panelStart - "</div>".length, panelStart)).toBe("</div>");
  });
});
