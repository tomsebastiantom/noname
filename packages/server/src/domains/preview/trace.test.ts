import { describe, expect, it, vi } from "vitest";
import { createPreviewCommentService } from "./comments";
import { createReviewShareService, snapshotRevision } from "./shares";
import {
  createMemoryCommentStore,
  createMemoryDocumentStore,
  previewDocumentRow,
  snapshotRow,
} from "./test-helpers";
import { createPreviewTraceService } from "./trace";

/**
 * The decision trace (D4/P5, re-scoped to promotion).
 *
 * The cases that matter are the disagreements it must report honestly: a stale approval, a change request,
 * a revoked link that must not govern, and a revision too large to fingerprint (which must not be trusted).
 * `approvalForSnapshot` and the trace are asserted against each other — one `governingEntry`, one scan.
 */

const TARGET = "7f9ecf82-e3be-4fca-a3e7-4ccae491a530";
const NOW = Date.parse("2026-12-01T09:00:00.000Z");

const SPEC = {
  root: "root",
  elements: {
    root: { type: "Page", children: ["hero"] },
    hero: { type: "Hero", props: { title: "Header" } },
  },
};

function fixture(
  options: { audit?: Parameters<typeof createPreviewTraceService>[0]["audit"] } = {},
) {
  const documents = createMemoryDocumentStore();
  documents.snapshots.push(snapshotRow({ id: TARGET }));
  documents.rows.push(previewDocumentRow({ snapshotId: TARGET, data: { spec: SPEC } }));
  const comments = createMemoryCommentStore();
  const shareService = createReviewShareService(documents, { now: () => NOW });
  const commentService = createPreviewCommentService({ comments, documents }, { now: () => NOW });
  const trace = createPreviewTraceService(
    { documents, shares: shareService, comments: commentService, audit: options.audit },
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

async function decidedShare(
  service: ReturnType<typeof createReviewShareService>,
  decision: "approved" | "changes_requested",
  createdBy = "editor-1",
) {
  const created = await service.create({
    orgId: "org-1",
    createdBy,
    snapshotId: TARGET,
    audienceKey: null,
    locale: null,
    path: "/",
  });
  await service.decide(created.token, decision);
  return created;
}

describe("preview decision trace (D4/P5, re-scoped)", () => {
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
    const approved = result?.timeline.find((step) => step.kind === "approved");
    expect(approved).toMatchObject({ actor: "Client reviewer" });
    expect(approved?.detail).toContain("Revision ");
  });

  it("marks the approval stale after a republish and names the refusal", async () => {
    const { trace, shareService, documents } = fixture();
    await approvedShare(shareService);
    const row = documents.rows[0];
    if (!row) throw new Error("preview row missing");
    row.data = { spec: { root: "root", elements: { root: { type: "Page" } } } };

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
    await decidedShare(shareService, "approved");
    const second = await decidedShare(shareService, "changes_requested", "editor-2");

    const result = await trace.trace("org-1", TARGET);
    expect(result?.verdict).toMatchObject({
      shareId: second.shareId,
      decision: "changes_requested",
    });
    expect(result?.reviews).toHaveLength(2);
    expect(result?.promotion.blockers.map((blocker) => blocker.code)).toEqual([
      "changes_requested",
    ]);
    // A change request carries no approval revision; the timeline says so instead of printing "unknown".
    const step = result?.timeline.find((entry) => entry.kind === "changes_requested");
    expect(step?.detail).toContain("No approval revision");
  });

  it("keeps a revoked link in the history, and lets an older standing decision govern", async () => {
    const { trace, shareService } = fixture();
    const older = await decidedShare(shareService, "approved", "editor-1");
    const newer = await decidedShare(shareService, "changes_requested", "editor-2");
    await shareService.revoke("org-1", newer.shareId);

    const result = await trace.trace("org-1", TARGET);
    // The revoked link does not govern; the approval nobody revoked is still the standing decision.
    expect(result?.verdict).toMatchObject({ shareId: older.shareId, decision: "approved" });
    expect(result?.promotion.allowed).toBe(true);
    expect(result?.reviews.find((review) => review.shareId === newer.shareId)).toMatchObject({
      state: "revoked",
    });

    const noneStanding = fixture();
    const only = await decidedShare(noneStanding.shareService, "approved");
    await noneStanding.shareService.revoke("org-1", only.shareId);
    const withoutDecision = await noneStanding.trace.trace("org-1", TARGET);
    expect(withoutDecision?.verdict).toBeNull();
    expect(withoutDecision?.promotion.blockers.map((blocker) => blocker.code)).toEqual([
      "no_approval",
    ]);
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
    expect(result?.promotion.blockers.map((blocker) => blocker.code)).toEqual(["changeset_closed"]);
    const promoted = result?.timeline.find((step) => step.kind === "changeset_promoted");
    expect(promoted).toMatchObject({ actor: "unattributed" });
    expect(promoted?.detail).toContain("No audit reader is mounted");
  });

  it("attributes a promotion from its audit row, including the blockers it accepted", async () => {
    const auditRows = [
      {
        action: "preview.changeset.promoted",
        actorType: "user",
        actorId: "admin-1",
        metadata: { blockersAcknowledged: ["stale_approval"] },
        occurredAt: new Date("2026-11-30T12:00:00.000Z"),
        recordedAt: new Date("2026-11-30T12:00:01.000Z"),
      },
    ];
    const { trace, documents, shareService } = fixture({
      audit: { listAudit: async () => auditRows },
    });
    await approvedShare(shareService);
    documents.snapshots[0] = snapshotRow({
      id: TARGET,
      state: "promoted",
      promotedAt: new Date("2026-11-30T12:00:00.000Z"),
    });

    const result = await trace.trace("org-1", TARGET);
    const promoted = result?.timeline.find((step) => step.kind === "changeset_promoted");
    // The role is the readable actor; the id and what was accepted are in the detail.
    expect(promoted).toMatchObject({ actor: "Agency member" });
    expect(promoted?.detail).toContain("admin-1");
    expect(promoted?.detail).toContain("accepting: stale_approval");
  });

  it("takes the newest promotion row when the audit read returns several (out of order)", async () => {
    // The evidence read orders by `recorded_at`; the trace re-sorts by `occurredAt ?? recordedAt`. A second
    // promotion row (a retried request, or a re-promotion after a revert) must not win by arrival order.
    const auditRows = [
      {
        action: "preview.changeset.promoted",
        actorType: "user",
        actorId: "admin-older",
        metadata: { blockersAcknowledged: [] },
        occurredAt: new Date("2026-11-29T09:00:00.000Z"),
        recordedAt: new Date("2026-11-29T09:00:01.000Z"),
      },
      {
        action: "preview.changeset.promoted",
        actorType: "user",
        actorId: "admin-newer",
        metadata: { blockersAcknowledged: ["stale_approval"] },
        // A row without `occurredAt` (the contract allows it) must still order by recordedAt, not throw.
        recordedAt: new Date("2026-11-30T12:00:01.000Z"),
      },
      {
        action: "something.else",
        actorType: "service",
        actorId: "worker",
        occurredAt: new Date("2026-12-01T00:00:00.000Z"),
        recordedAt: new Date("2026-12-01T00:00:00.000Z"),
      },
    ];
    const { trace, documents, shareService } = fixture({
      audit: { listAudit: async () => auditRows },
    });
    await approvedShare(shareService);
    documents.snapshots[0] = snapshotRow({
      id: TARGET,
      state: "promoted",
      promotedAt: new Date("2026-11-30T12:00:00.000Z"),
    });

    const result = await trace.trace("org-1", TARGET);
    const promoted = result?.timeline.find((step) => step.kind === "changeset_promoted");
    expect(promoted).toMatchObject({ actor: "Agency member" });
    expect(promoted?.detail).toContain("admin-newer");
    expect(promoted?.detail).not.toContain("admin-older");
    expect(promoted?.detail).toContain("accepting: stale_approval");
  });

  it("says so when no promotion row is found, even though the changeset is promoted", async () => {
    const { trace, documents, shareService } = fixture({
      audit: {
        listAudit: async () => [
          {
            action: "something.else",
            actorType: "service",
            actorId: "worker",
            occurredAt: new Date("2026-12-01T00:00:00.000Z"),
            recordedAt: new Date("2026-12-01T00:00:00.000Z"),
          },
        ],
      },
    });
    await approvedShare(shareService);
    documents.snapshots[0] = snapshotRow({
      id: TARGET,
      state: "promoted",
      promotedAt: new Date("2026-11-30T12:00:00.000Z"),
    });

    const result = await trace.trace("org-1", TARGET);
    const promoted = result?.timeline.find((step) => step.kind === "changeset_promoted");
    expect(promoted).toMatchObject({ actor: "unattributed" });
    expect(promoted?.detail).toContain("No promotion audit row was found");
  });

  it("does not fail the trace when the audit read fails", async () => {
    const { trace, documents, shareService } = fixture({
      audit: {
        listAudit: async () => {
          throw new Error("audit store unavailable");
        },
      },
    });
    await approvedShare(shareService);
    documents.snapshots[0] = snapshotRow({
      id: TARGET,
      state: "promoted",
      promotedAt: new Date("2026-11-30T12:00:00.000Z"),
    });
    const result = await trace.trace("org-1", TARGET);
    const promoted = result?.timeline.find((step) => step.kind === "changeset_promoted");
    expect(promoted).toMatchObject({ actor: "unattributed" });
    expect(promoted?.detail).toContain("audit read failed");
  });

  it("counts the whole changeset's threads and folds them into the timeline", async () => {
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
    // `home` is the only page the changeset published; both comments are on it.
    expect(result?.comments).toEqual({ open: 1, resolved: 1, carried: 0 });
    const kinds = result?.timeline.map((step) => step.kind) ?? [];
    expect(kinds).toContain("comment_added");
    expect(kinds).toContain("comment_resolved");
    const resolvedStep = result?.timeline.find((step) => step.kind === "comment_resolved");
    expect(resolvedStep).toMatchObject({ actor: "Agency member" });
  });

  it("never exposes another tenant's changeset", async () => {
    const { trace } = fixture();
    expect(await trace.trace("org-2", TARGET)).toBeNull();
  });

  it("derives the verdict from one revision scan, not two (P1-3)", async () => {
    const documents = createMemoryDocumentStore();
    documents.snapshots.push(snapshotRow({ id: TARGET }));
    documents.rows.push(previewDocumentRow({ snapshotId: TARGET, data: { spec: SPEC } }));
    const scan = vi.fn(documents.listSnapshotDocuments.bind(documents));
    const store = { ...documents, listSnapshotDocuments: scan };
    // The shares service and the trace are bound to the *same* instrumented store, as in the composition
    // root: a second read would be visible here and could disagree after a publish.
    const shares = createReviewShareService(store, { now: () => NOW });
    const comments = createPreviewCommentService(
      { comments: createMemoryCommentStore(), documents: store },
      { now: () => NOW },
    );
    const trace = createPreviewTraceService(
      { documents: store, shares, comments },
      { now: () => NOW },
    );
    await decidedShare(shares, "approved");
    scan.mockClear();
    await trace.trace("org-1", TARGET);
    expect(scan).toHaveBeenCalledTimes(1);
  });

  it("refuses to trust a revision above the row cap", async () => {
    const cap = 20_000;
    const documents = createMemoryDocumentStore();
    documents.snapshots.push(snapshotRow({ id: TARGET }));
    const seed = Array.from({ length: cap + 1 }, (_, index) =>
      previewDocumentRow({
        id: `preview-${String(index).padStart(6, "0")}`,
        snapshotId: TARGET,
        type: "content",
        key: `product-${index}`,
        data: { spec: { root: "root", elements: {} }, index },
      }),
    );
    const store = createMemoryDocumentStore(seed);
    store.snapshots.push(snapshotRow({ id: TARGET }));
    const revision = await snapshotRevision(store, "org-1", TARGET);
    expect(revision.truncated).toBe(true);

    const shares = createReviewShareService(store, { now: () => NOW });
    const comments = createPreviewCommentService(
      { comments: createMemoryCommentStore(), documents: store },
      { now: () => NOW },
    );
    const trace = createPreviewTraceService(
      { documents: store, shares, comments },
      { now: () => NOW },
    );
    // The approval itself must refuse: a hash that cannot cover every row must not be stored as an approval.
    const created = await shares.create({
      orgId: "org-1",
      createdBy: "editor-1",
      snapshotId: TARGET,
      audienceKey: null,
      locale: null,
      path: "/",
    });
    expect(await shares.decide(created.token, "approved")).toEqual({ kind: "too_large" });
    expect(await shares.approvalForSnapshot("org-1", TARGET)).toBeNull();

    const result = await trace.trace("org-1", TARGET);
    expect(result?.promotion.allowed).toBe(false);
    expect(result?.promotion.blockers.map((blocker) => blocker.code)).toEqual([
      "fingerprint_truncated",
    ]);
  }, 30_000);

  it("agrees with approvalForSnapshot in every verdict shape (cross-check)", async () => {
    const scenarios: Array<{
      name: string;
      prepare: (service: ReturnType<typeof createReviewShareService>) => Promise<void>;
      expected: { decision: "approved" | "changes_requested"; stale: boolean } | null;
    }> = [
      {
        name: "approved",
        prepare: async (service) => {
          await decidedShare(service, "approved");
        },
        expected: { decision: "approved", stale: false },
      },
      {
        name: "stale",
        prepare: async (service) => {
          await decidedShare(service, "approved");
        },
        expected: { decision: "approved", stale: true },
      },
      {
        name: "changes_requested",
        prepare: async (service) => {
          await decidedShare(service, "changes_requested");
        },
        expected: { decision: "changes_requested", stale: false },
      },
      {
        name: "revoked",
        prepare: async (service) => {
          const share = await decidedShare(service, "approved");
          await service.revoke("org-1", share.shareId);
        },
        expected: null,
      },
    ];

    for (const scenario of scenarios) {
      const { trace, shareService, documents } = fixture();
      await scenario.prepare(shareService);
      if (scenario.name === "stale") {
        const row = documents.rows[0];
        if (!row) throw new Error("preview row missing");
        row.data = { spec: { root: "root", elements: { root: { type: "Page" } } } };
      }
      const result = await trace.trace("org-1", TARGET);
      const verdict = await shareService.approvalForSnapshot("org-1", TARGET);
      expect(result?.verdict?.decision ?? null).toBe(scenario.expected?.decision ?? null);
      expect(result?.verdict?.stale ?? false).toBe(scenario.expected?.stale ?? false);
      expect(verdict?.decision ?? null).toBe(scenario.expected?.decision ?? null);
      expect(verdict?.stale ?? false).toBe(scenario.expected?.stale ?? false);
      // The guard and the trace answer the same question: blockers exist exactly when the verdict is not
      // an approval that still holds.
      const approvalHolds =
        verdict?.decision === "approved" &&
        verdict.stale === false &&
        result?.changeset.state === "open";
      expect(result?.promotion.allowed ?? false).toBe(approvalHolds);
    }
  });
});
