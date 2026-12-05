import { describe, expect, it } from "vitest";
import { createPreviewCommentService } from "./comments";
import { createReviewShareService } from "./shares";
import {
  createMemoryCommentStore,
  createMemoryDocumentStore,
  previewDocumentRow,
  snapshotRow,
} from "./test-helpers";
import { createPreviewTraceService } from "./trace";

/**
 * The decision trace (D4/P5).
 *
 * It exists to answer "why is this version promotable" from recorded facts, replacing impersonation. The
 * cases that fail on `8083e99b` are all of them — the trace does not exist — and the ones that matter most
 * are the disagreements it must report honestly:
 *
 * - an approval taken before a republish is **stale**, and the trace names the refusal;
 * - a revoked link does not govern, but it stays in the history;
 * - a promotion whose actor nothing recorded is reported as `unattributed`, never guessed.
 */

const TARGET = "7f9ecf82-e3be-4fca-a3e7-4ccae491a530";
const NOW = Date.parse("2026-12-01T09:00:00.000Z");

function fixture() {
  const documents = createMemoryDocumentStore();
  documents.snapshots.push(snapshotRow({ id: TARGET }));
  documents.rows.push(
    previewDocumentRow({
      snapshotId: TARGET,
      data: { root: "root", elements: { hero: { title: "Original" } } },
    }),
  );
  const comments = createMemoryCommentStore();
  const shareService = createReviewShareService(documents, { now: () => NOW });
  const commentService = createPreviewCommentService({ comments, documents }, { now: () => NOW });
  const trace = createPreviewTraceService(
    { documents, shares: shareService, comments: commentService },
    { now: () => NOW },
  );
  return { documents, comments, shareService, commentService, trace };
}

async function approvedShare(service: ReturnType<typeof createReviewShareService>) {
  const created = await service.create({
    orgId: "org-1",
    createdBy: "editor-1",
    snapshotId: TARGET,
    audienceKey: null,
    locale: null,
    path: "/",
  });
  await service.decide(created.token, "approved");
  return created;
}

describe("preview decision trace (D4/P5)", () => {
  it("says there is no decision yet", async () => {
    const { trace } = fixture();
    const result = await trace.trace("org-1", TARGET);
    expect(result?.verdict).toBeNull();
    expect(result?.promotion.allowed).toBe(false);
    expect(result?.promotion.blockers.map((blocker) => blocker.code)).toEqual(["no_approval"]);
    expect(result?.reviews).toEqual([]);
  });

  it("explains an approval with the revision it was taken at", async () => {
    const { trace, shareService } = fixture();
    const created = await approvedShare(shareService);

    const result = await trace.trace("org-1", TARGET);
    expect(result?.verdict).toMatchObject({
      shareId: created.shareId,
      state: "approved",
      decision: "approved",
      stale: false,
      issuedBy: "editor-1",
    });
    expect(result?.promotion.allowed).toBe(true);
    expect(result?.revision.matches).toBe(true);
    expect(result?.revision.approvedFingerprint).toBe(result?.revision.currentFingerprint);
    expect(result?.timeline.map((step) => step.kind)).toEqual(
      expect.arrayContaining(["changeset_created", "share_issued", "approved"]),
    );
    const approved = result?.timeline.find((step) => step.kind === "approved");
    expect(approved).toMatchObject({ actor: "Client reviewer" });
    expect(approved?.detail).toContain("Revision ");
  });

  it("marks the approval stale after a republish and names the refusal", async () => {
    const { trace, shareService, documents } = fixture();
    await approvedShare(shareService);
    // A republish upserts the preview row in place; the fingerprint covers the payload, so this is exactly
    // what a "publish to preview" over an approved changeset does.
    const row = documents.rows[0];
    if (!row) throw new Error("preview row missing");
    row.data = { root: "root", elements: { hero: { title: "Changed after approval" } } };

    const result = await trace.trace("org-1", TARGET);
    expect(result?.verdict?.stale).toBe(true);
    expect(result?.revision.matches).toBe(false);
    expect(result?.promotion.allowed).toBe(false);
    expect(result?.promotion.blockers.map((blocker) => blocker.code)).toEqual(["stale_approval"]);
    expect(result?.timeline.find((step) => step.kind === "approved")?.detail).toContain(
      "no longer the published changeset",
    );
  });

  it("reports a change request as a blocker, and a newer decision as the governing one", async () => {
    const { trace, shareService } = fixture();
    await approvedShare(shareService);
    const second = await shareService.create({
      orgId: "org-1",
      createdBy: "editor-2",
      snapshotId: TARGET,
      audienceKey: null,
      locale: null,
      path: "/",
    });
    await shareService.decide(second.token, "changes_requested");

    const result = await trace.trace("org-1", TARGET);
    expect(result?.verdict).toMatchObject({
      shareId: second.shareId,
      decision: "changes_requested",
    });
    expect(result?.reviews).toHaveLength(2);
    expect(result?.promotion.blockers.map((blocker) => blocker.code)).toEqual([
      "changes_requested",
    ]);
  });

  it("keeps a revoked link in the history but out of the governing verdict", async () => {
    const { trace, shareService } = fixture();
    const created = await approvedShare(shareService);
    await shareService.revoke("org-1", created.shareId);

    const result = await trace.trace("org-1", TARGET);
    expect(result?.verdict).toBeNull();
    expect(result?.reviews[0]).toMatchObject({ state: "revoked", revokedAt: expect.any(String) });
    expect(result?.promotion.blockers.map((blocker) => blocker.code)).toEqual(["no_approval"]);
  });

  it("reports a promotion whose actor nothing recorded as unattributed", async () => {
    const { trace, documents, shareService } = fixture();
    await approvedShare(shareService);
    documents.snapshots[0] = snapshotRow({
      id: TARGET,
      state: "promoted",
      promotedAt: new Date("2026-11-30T12:00:00.000Z"),
    });

    const result = await trace.trace("org-1", TARGET);
    expect(result?.changeset.state).toBe("promoted");
    expect(result?.promotion.promotedAt).toBe("2026-11-30T12:00:00.000Z");
    // The changeset is closed, so it cannot be promoted again; that is the blocker, not the approval.
    expect(result?.promotion.blockers.map((blocker) => blocker.code)).toEqual(["changeset_closed"]);
    const promoted = result?.timeline.find((step) => step.kind === "changeset_promoted");
    expect(promoted).toMatchObject({ actor: "unattributed" });
    expect(promoted?.detail).toContain("records no actor");
  });

  it("counts comments and folds them into the timeline", async () => {
    const { trace, commentService } = fixture();
    const first = await commentService.add({
      orgId: "org-1",
      snapshotId: TARGET,
      pageKey: "home",
      elementId: "hero",
      body: "Headline is too long",
      author: { kind: "member", id: "editor-1" },
    });
    if (first.kind !== "ok") throw new Error("comment not created");
    await commentService.add({
      orgId: "org-1",
      snapshotId: TARGET,
      pageKey: "home",
      body: "Second note",
      author: { kind: "reviewer", id: "share:abc", shareId: "abc" },
    });
    await commentService.resolve({
      orgId: "org-1",
      id: first.comment.id,
      resolved: true,
      actorId: "editor-2",
    });

    const result = await trace.trace("org-1", TARGET);
    expect(result?.comments).toEqual({ open: 1, resolved: 1 });
    const kinds = result?.timeline.map((step) => step.kind) ?? [];
    expect(kinds).toContain("comment_added");
    expect(kinds).toContain("comment_resolved");
    const resolvedStep = result?.timeline.find((step) => step.kind === "comment_resolved");
    expect(resolvedStep).toMatchObject({ actor: "editor-2" });
  });

  it("never exposes another tenant's changeset", async () => {
    const { trace } = fixture();
    expect(await trace.trace("org-2", TARGET)).toBeNull();
  });
});
