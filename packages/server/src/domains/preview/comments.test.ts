import { describe, expect, it } from "vitest";
import type { PreviewCommentRow } from "./comments";
import { CHANGESET_NOTE_PAGE, createPreviewCommentService } from "./comments";
import {
  createMemoryCommentStore,
  createMemoryDocumentStore,
  previewDocumentRow,
  snapshotRow,
} from "./test-helpers";

/**
 * The comment service (PREVIEW-IMPLEMENTATION-PLAN P4).
 *
 * These are the cases that fail on `8083e99b` — the whole feature is absent there:
 *
 * - a comment survives a republish while its element exists, and is reported orphaned (with its last
 *   known path) when the element is gone;
 * - a comment written against a **later** changeset is not shown for an earlier one — the thread must not
 *   contain a conversation that had not happened when the version was published;
 * - resolving is reversible, tenant-scoped, and attributes the resolver;
 * - a promoted changeset refuses new comments (the review is over).
 *
 * The fixture uses the memory port, not a mock: the same store answers for both snapshots, so a query that
 * forgets the `orgId` or the `snapshotId` returns the wrong row and the test fails.
 */

const EARLIER = "11111111-1111-4111-8111-111111111111";
const TARGET = "7f9ecf82-e3be-4fca-a3e7-4ccae491a530";
const LATER = "22222222-2222-4222-8222-222222222222";
const NOW = Date.parse("2026-12-01T09:00:00.000Z");

function fixture() {
  const documents = createMemoryDocumentStore();
  documents.snapshots.push(
    snapshotRow({ id: EARLIER, createdAt: new Date("2026-11-01T00:00:00.000Z") }),
    snapshotRow({ id: TARGET, createdAt: new Date("2026-11-10T00:00:00.000Z") }),
    snapshotRow({ id: LATER, createdAt: new Date("2026-11-20T00:00:00.000Z") }),
  );
  // The target changeset's published layout has `hero` and `cta`; `legacy` exists only in the earlier one.
  documents.rows.push(
    previewDocumentRow({
      id: "layout-earlier",
      snapshotId: EARLIER,
      key: "home",
      data: { root: "root", elements: { hero: { type: "Hero" }, legacy: { type: "Legacy" } } },
    }),
    previewDocumentRow({
      id: "layout-target",
      snapshotId: TARGET,
      key: "home",
      data: { root: "root", elements: { hero: { type: "Hero" }, cta: { type: "Cta" } } },
    }),
  );
  const comments = createMemoryCommentStore();
  const service = createPreviewCommentService({ comments, documents }, { now: () => NOW });
  return { documents, comments, service };
}

function row(overrides: Partial<PreviewCommentRow> = {}): PreviewCommentRow {
  return {
    id: "seeded-1",
    orgId: "org-1",
    snapshotId: TARGET,
    pageKey: "home",
    elementId: "hero",
    elementPath: "Header › Hero",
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

describe("preview comments (D3/P4)", () => {
  it("carries a thread into a newer changeset while its element exists", async () => {
    const { service } = fixture();
    const added = await service.add({
      orgId: "org-1",
      snapshotId: EARLIER,
      pageKey: "home",
      elementId: "hero",
      elementPath: "Header › Hero",
      body: "Tighten the headline",
      author: { kind: "member", id: "editor-1" },
    });
    expect(added.kind).toBe("ok");

    const list = await service.list({ orgId: "org-1", snapshotId: TARGET, pageKey: "home" });
    expect(list?.comments).toHaveLength(1);
    expect(list?.comments[0]).toMatchObject({
      elementId: "hero",
      orphaned: false,
      carriedFromSnapshotId: EARLIER,
      body: "Tighten the headline",
    });
    expect(list?.counts).toEqual({ open: 1, resolved: 0, orphaned: 0 });
  });

  it("orphans a thread whose element is gone, keeping its last known path", async () => {
    const { service } = fixture();
    await service.add({
      orgId: "org-1",
      snapshotId: EARLIER,
      pageKey: "home",
      elementId: "legacy",
      elementPath: "Footer › Legacy strip",
      body: "Drop this strip",
      author: { kind: "member", id: "editor-1" },
    });

    const list = await service.list({ orgId: "org-1", snapshotId: TARGET, pageKey: "home" });
    expect(list?.comments[0]).toMatchObject({
      elementId: "legacy",
      elementPath: "Footer › Legacy strip",
      orphaned: true,
      carriedFromSnapshotId: EARLIER,
    });
    // Orphaned threads are still counted as open: the conversation is unfinished, not closed.
    expect(list?.counts).toEqual({ open: 1, resolved: 0, orphaned: 1 });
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
      body: "The whole hero is wrong",
      author: { kind: "reviewer", id: "share:share-1", shareId: "share-1" },
    });

    const list = await service.list({ orgId: "org-1", snapshotId: TARGET, pageKey: "home" });
    expect(list?.comments).toHaveLength(1);
    expect(list?.comments[0]).toMatchObject({
      pageKey: CHANGESET_NOTE_PAGE,
      elementId: null,
      orphaned: false,
      authorKind: "reviewer",
      authorId: "share:share-1",
    });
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

  it("names the author of a reviewer note without trusting a name from the request", async () => {
    const { service } = fixture();
    await service.add({
      orgId: "org-1",
      snapshotId: TARGET,
      pageKey: "home",
      body: "Please fix the price",
      author: { kind: "reviewer", id: "share:abc", shareId: "abc" },
    });
    const steps = await service.steps("org-1", TARGET);
    expect(steps).toHaveLength(1);
    expect(steps[0]).toMatchObject({
      kind: "comment_added",
      actor: "Client reviewer",
      detail: "Please fix the price",
    });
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
      row({ id: "a" }),
      row({
        id: "b",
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
        data: { root: "root", elements: { hero: {} } },
      }),
    );
    const service = createPreviewCommentService({ comments, documents }, { now: () => NOW });
    const list = await service.list({ orgId: "org-1", snapshotId: TARGET, pageKey: "home" });
    expect(list?.counts).toEqual({ open: 1, resolved: 1, orphaned: 0 });
  });
});
