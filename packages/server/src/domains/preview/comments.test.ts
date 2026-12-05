import { describe, expect, it } from "vitest";
import type { PreviewCommentRow } from "./comments";
import {
  CHANGESET_NOTE_PAGE,
  createPreviewCommentService,
  elementPathOf,
  type LayoutSpec,
} from "./comments";
import {
  createMemoryCommentStore,
  createMemoryDocumentStore,
  previewDocumentRow,
  snapshotRow,
} from "./test-helpers";

/**
 * The comment service (PREVIEW-IMPLEMENTATION-PLAN P4).
 *
 * Fixtures use the **real** stored layout shape `{ spec: { root, elements } }`. An earlier fixture put
 * `elements` at the top level, which made every anchored comment look orphaned in production while the
 * tests stayed green — the first two cases here are that regression, asserted in both directions.
 */

const EARLIER = "11111111-1111-4111-8111-111111111111";
const TARGET = "7f9ecf82-e3be-4fca-a3e7-4ccae491a530";
const LATER = "22222222-2222-4222-8222-222222222222";
const NOW = Date.parse("2026-12-01T09:00:00.000Z");

const SPEC: LayoutSpec = {
  root: "root",
  elements: {
    root: { type: "Page", children: ["hero"] },
    hero: { type: "Hero", props: { title: "Header" }, children: ["cta"] },
    cta: { type: "Cta", props: { label: "Buy now" } },
  },
};

function fixture(overrides: { targetSpec?: LayoutSpec | null } = {}) {
  const documents = createMemoryDocumentStore();
  documents.snapshots.push(
    snapshotRow({ id: EARLIER, createdAt: new Date("2026-11-01T00:00:00.000Z") }),
    snapshotRow({ id: TARGET, createdAt: new Date("2026-11-10T00:00:00.000Z") }),
    snapshotRow({ id: LATER, createdAt: new Date("2026-11-20T00:00:00.000Z") }),
  );
  documents.rows.push(
    previewDocumentRow({
      id: "layout-earlier",
      snapshotId: EARLIER,
      key: "home",
      data: { spec: SPEC },
    }),
  );
  const targetSpec = overrides.targetSpec === undefined ? SPEC : overrides.targetSpec;
  if (targetSpec) {
    documents.rows.push(
      previewDocumentRow({
        id: "layout-target",
        snapshotId: TARGET,
        key: "home",
        data: { spec: targetSpec },
      }),
    );
  }
  const comments = createMemoryCommentStore();
  const service = createPreviewCommentService({ comments, documents }, { now: () => NOW });
  return { documents, comments, service };
}

function row(overrides: Partial<PreviewCommentRow> = {}): PreviewCommentRow {
  return {
    id: "00000000-0000-4000-8000-0000000000ff",
    orgId: "org-1",
    snapshotId: TARGET,
    pageKey: "home",
    elementId: "hero",
    elementPath: "Header",
    locale: null,
    body: "seeded",
    authorKind: "member",
    authorId: "editor-1",
    shareId: null,
    resolvedAt: null,
    resolvedBy: null,
    createdAt: new Date("2026-11-15T00:00:00.000Z"),
    updatedAt: new Date("2026-11-15T00:00:00.000Z"),
    ...overrides,
  };
}

describe("element paths", () => {
  it("walks the stored spec and labels each hop", () => {
    expect(elementPathOf(SPEC, "cta")).toBe("Header › Buy now");
    expect(elementPathOf(SPEC, "hero")).toBe("Header");
    expect(elementPathOf(SPEC, "missing")).toBeNull();
    expect(elementPathOf(null, "hero")).toBeNull();
  });
});

describe("preview comments (D3/P4)", () => {
  it("reads the real payload shape: an anchored comment on a published section is not orphaned", async () => {
    const { service } = fixture();
    const added = await service.add({
      orgId: "org-1",
      snapshotId: TARGET,
      pageKey: "home",
      elementId: "hero",
      body: "Tighten the headline",
      author: { kind: "member", id: "editor-1" },
    });
    expect(added.kind).toBe("ok");
    if (added.kind !== "ok") return;
    expect(added.comment.orphaned).toBe(false);
    // The path is derived from the changeset's spec, not typed by the client.
    expect(added.comment.elementPath).toBe("Header");

    const list = await service.list({ orgId: "org-1", snapshotId: TARGET, pageKey: "home" });
    expect(list?.comments[0]).toMatchObject({ elementId: "hero", orphaned: false });
  });

  it("orphans a comment when its element is not in this changeset's spec", async () => {
    // The target changeset published a spec without `hero`: an approval/comment thread that pointed there
    // is now orphaned, and keeps the last known path written when it was created.
    const { service } = fixture({
      targetSpec: { root: "root", elements: { root: { type: "Page" } } },
    });
    await service.add({
      orgId: "org-1",
      snapshotId: EARLIER,
      pageKey: "home",
      elementId: "hero",
      body: "Tighten the headline",
      author: { kind: "member", id: "editor-1" },
    });

    const list = await service.list({ orgId: "org-1", snapshotId: TARGET, pageKey: "home" });
    expect(list?.comments[0]).toMatchObject({
      elementId: "hero",
      elementPath: "Header",
      orphaned: true,
      carriedFromSnapshotId: EARLIER,
    });
    expect(list?.counts).toEqual({ open: 1, resolved: 0, orphaned: 1 });
  });

  it("carries a thread into a newer changeset while its element still exists", async () => {
    const { service } = fixture();
    await service.add({
      orgId: "org-1",
      snapshotId: EARLIER,
      pageKey: "home",
      elementId: "hero",
      body: "Tighten the headline",
      author: { kind: "member", id: "editor-1" },
    });

    const list = await service.list({ orgId: "org-1", snapshotId: TARGET, pageKey: "home" });
    expect(list?.comments[0]).toMatchObject({
      elementId: "hero",
      orphaned: false,
      carriedFromSnapshotId: EARLIER,
    });
    expect(list?.counts).toEqual({ open: 1, resolved: 0, orphaned: 0 });
  });

  it("does not show a comment written against a later changeset", async () => {
    const { service } = fixture();
    await service.add({
      orgId: "org-1",
      snapshotId: LATER,
      pageKey: "home",
      elementId: "hero",
      body: "Future remark",
      author: { kind: "member", id: "editor-1" },
    });

    const list = await service.list({ orgId: "org-1", snapshotId: TARGET, pageKey: "home" });
    expect(list?.comments).toEqual([]);
  });

  it("keeps changeset-level notes in a page thread and marks their anchor", async () => {
    const { service } = fixture();
    await service.add({
      orgId: "org-1",
      snapshotId: TARGET,
      pageKey: CHANGESET_NOTE_PAGE,
      locale: "fr",
      body: "The whole hero is wrong",
      author: { kind: "reviewer", id: "share:share-1", shareId: "share-1" },
    });

    const list = await service.list({ orgId: "org-1", snapshotId: TARGET, pageKey: "home" });
    expect(list?.comments).toHaveLength(1);
    expect(list?.comments[0]).toMatchObject({
      pageKey: CHANGESET_NOTE_PAGE,
      elementId: null,
      elementPath: null,
      orphaned: false,
      authorKind: "reviewer",
      authorId: "share:share-1",
      locale: "fr",
    });
  });

  it("refuses to anchor a comment to a section this changeset did not publish", async () => {
    const { service, comments } = fixture({
      targetSpec: { root: "root", elements: { root: { type: "Page" } } },
    });
    const result = await service.add({
      orgId: "org-1",
      snapshotId: TARGET,
      pageKey: "home",
      elementId: "cta",
      body: "Buy button copy",
      author: { kind: "member", id: "editor-1" },
    });
    expect(result.kind).toBe("not_in_changeset");
    expect(comments.rows).toHaveLength(0);
  });

  it("refuses a comment on a changeset that is no longer open", async () => {
    const { documents, service } = fixture();
    documents.snapshots[1] = snapshotRow({ id: TARGET, state: "promoted" });
    const result = await service.add({
      orgId: "org-1",
      snapshotId: TARGET,
      pageKey: "home",
      body: "Too late",
      author: { kind: "member", id: "editor-1" },
    });
    expect(result.kind).toBe("closed");
  });

  it("does not create a comment for another tenant or an unknown changeset", async () => {
    const { service, comments } = fixture();
    const otherOrg = await service.add({
      orgId: "org-2",
      snapshotId: TARGET,
      pageKey: "home",
      body: "Cross-tenant",
      author: { kind: "member", id: "editor-2" },
    });
    expect(otherOrg.kind).toBe("not_found");
    const unknown = await service.add({
      orgId: "org-1",
      snapshotId: "33333333-3333-4333-8333-333333333333",
      pageKey: "home",
      body: "Nowhere",
      author: { kind: "member", id: "editor-1" },
    });
    expect(unknown.kind).toBe("not_found");
    expect(comments.rows).toHaveLength(0);
  });

  it("resolves and reopens a thread, attributing the resolver", async () => {
    const { service } = fixture();
    const added = await service.add({
      orgId: "org-1",
      snapshotId: TARGET,
      pageKey: "home",
      elementId: "hero",
      body: "Fix the spacing",
      author: { kind: "member", id: "editor-1" },
    });
    if (added.kind !== "ok") throw new Error("comment not created");

    const resolved = await service.resolve({
      orgId: "org-1",
      id: added.comment.id,
      resolved: true,
      actorId: "editor-2",
    });
    expect(resolved.kind).toBe("ok");
    if (resolved.kind !== "ok") return;
    expect(resolved.comment.resolvedBy).toBe("editor-2");
    expect(resolved.comment.resolvedAt).toBe(new Date(NOW).toISOString());

    const reopened = await service.resolve({
      orgId: "org-1",
      id: added.comment.id,
      resolved: false,
      actorId: "editor-2",
    });
    expect(reopened.kind).toBe("ok");
    if (reopened.kind !== "ok") return;
    expect(reopened.comment.resolvedAt).toBeNull();
    expect(reopened.comment.resolvedBy).toBeNull();
  });

  it("can resolve an orphaned thread: resolve records a state, not a location", async () => {
    const { service } = fixture({
      targetSpec: { root: "root", elements: { root: { type: "Page" } } },
    });
    const added = await service.add({
      orgId: "org-1",
      snapshotId: EARLIER,
      pageKey: "home",
      elementId: "hero",
      body: "Old section",
      author: { kind: "member", id: "editor-1" },
    });
    if (added.kind !== "ok") throw new Error("comment not created");
    const resolved = await service.resolve({
      orgId: "org-1",
      id: added.comment.id,
      resolved: true,
      actorId: "editor-2",
    });
    expect(resolved.kind).toBe("ok");
    if (resolved.kind !== "ok") return;
    // Resolved against its own changeset, where the element still exists.
    expect(resolved.comment.resolvedAt).toBeTruthy();
    expect(resolved.comment.orphaned).toBe(false);
  });

  it("cannot resolve another tenant's comment", async () => {
    const { service } = fixture();
    const added = await service.add({
      orgId: "org-1",
      snapshotId: TARGET,
      pageKey: "home",
      body: "Mine",
      author: { kind: "member", id: "editor-1" },
    });
    if (added.kind !== "ok") throw new Error("comment not created");
    const otherOrg = await service.resolve({
      orgId: "org-2",
      id: added.comment.id,
      resolved: true,
      actorId: "intruder",
    });
    expect(otherOrg.kind).toBe("not_found");
  });

  it("counts the whole changeset, including carried threads, and names roles instead of ids", async () => {
    const { service } = fixture();
    await service.add({
      orgId: "org-1",
      snapshotId: EARLIER,
      pageKey: "home",
      elementId: "hero",
      body: "Carried thread",
      author: { kind: "member", id: "editor-1" },
    });
    await service.add({
      orgId: "org-1",
      snapshotId: TARGET,
      pageKey: "home",
      elementId: "cta",
      body: "Reviewer note",
      author: { kind: "reviewer", id: "share:abc", shareId: "abc" },
    });

    const counts = await service.counts("org-1", TARGET, ["home"]);
    // The changeset published one layout, so its thread is `home`: one carried thread plus its own comment.
    expect(counts).toEqual({ open: 2, resolved: 0, carried: 1 });

    const steps = await service.steps("org-1", TARGET);
    expect(steps.map((step) => step.actor)).toEqual(["Client reviewer"]);
  });

  it("returns every thread of a changeset for the reviewer's read-only view", async () => {
    const { service } = fixture();
    await service.add({
      orgId: "org-1",
      snapshotId: TARGET,
      pageKey: "home",
      elementId: "hero",
      body: "Section remark",
      author: { kind: "member", id: "editor-1" },
    });
    await service.add({
      orgId: "org-1",
      snapshotId: TARGET,
      pageKey: CHANGESET_NOTE_PAGE,
      body: "Version remark",
      author: { kind: "reviewer", id: "share:abc", shareId: "abc" },
    });
    const threads = await service.allForSnapshot("org-1", TARGET);
    expect(threads.map((comment) => comment.body)).toEqual(["Section remark", "Version remark"]);
    expect(threads.map((comment) => comment.elementPath)).toEqual(["Header", null]);
  });

  it("orders changesets by createdAt and then by id, not by milliseconds alone", async () => {
    // Two changesets created in the same millisecond: `createdAt` cannot order them, and treating them as
    // equal would show a later version's comment on an earlier one.
    const documents = createMemoryDocumentStore();
    const sameInstant = new Date("2026-11-10T00:00:00.000Z");
    const lower = "7f9ecf82-e3be-4fca-a3e7-4ccae491a530";
    const higher = "ffffffff-ffff-4fff-8fff-ffffffffffff";
    documents.snapshots.push(
      snapshotRow({ id: lower, createdAt: sameInstant }),
      snapshotRow({ id: higher, createdAt: sameInstant }),
    );
    documents.rows.push(
      previewDocumentRow({
        id: "layout-lower",
        snapshotId: lower,
        key: "home",
        data: { spec: SPEC },
      }),
      previewDocumentRow({
        id: "layout-higher",
        snapshotId: higher,
        key: "home",
        data: { spec: SPEC },
      }),
    );
    const service = createPreviewCommentService(
      { comments: createMemoryCommentStore(), documents },
      { now: () => NOW },
    );
    await service.add({
      orgId: "org-1",
      snapshotId: higher,
      pageKey: "home",
      elementId: "hero",
      body: "Later version remark",
      author: { kind: "member", id: "editor-1" },
    });
    const list = await service.list({ orgId: "org-1", snapshotId: lower, pageKey: "home" });
    expect(list?.comments).toEqual([]);
  });

  it("returns null for a changeset that does not exist", async () => {
    const { service } = fixture();
    expect(
      await service.list({
        orgId: "org-1",
        snapshotId: "44444444-4444-4444-8444-444444444444",
        pageKey: "home",
      }),
    ).toBeNull();
  });

  it("seeds a resolved row and counts it, so the counts are not inferred from the write path", async () => {
    const comments = createMemoryCommentStore([
      row({ id: "00000000-0000-4000-8000-000000000011" }),
      row({
        id: "00000000-0000-4000-8000-000000000012",
        resolvedAt: new Date("2026-11-16T00:00:00.000Z"),
        resolvedBy: "editor-1",
      }),
    ]);
    const documents = createMemoryDocumentStore();
    documents.snapshots.push(snapshotRow({ id: TARGET }));
    documents.rows.push(
      previewDocumentRow({
        id: "layout-target",
        snapshotId: TARGET,
        key: "home",
        data: { spec: SPEC },
      }),
    );
    const service = createPreviewCommentService({ comments, documents }, { now: () => NOW });
    const list = await service.list({ orgId: "org-1", snapshotId: TARGET, pageKey: "home" });
    expect(list?.counts).toEqual({ open: 1, resolved: 1, orphaned: 0 });
  });
});
