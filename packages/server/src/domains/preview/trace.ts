import type {
  PreviewDecisionTrace,
  PreviewTraceBlocker,
  PreviewTraceReview,
  PreviewTraceStep,
} from "@noname/contracts/edge";
import { noteSwallowed } from "../../platform/swallowed";
import type { PreviewCommentService } from "./comments";
import {
  governingEntry,
  type PreviewShareStore,
  type ReviewShareSnapshot,
  reviewShareStateOf,
} from "./shares";

/**
 * The decision trace (PREVIEW-IMPLEMENTATION-PLAN P5, re-scoped — see §Re-scope in
 * `docs/2026-12-05/L11-COMMENTS-AND-DECISION-TRACE.md`).
 *
 * **Why derived, and not a new log.** Every fact this answers with already exists durably: the changeset
 * row (who published it, when, its state), the `review_share` rows (who issued the link, what the reviewer
 * decided, at which revision, whether it was revoked), the comments, and — since the promotion guard landed —
 * the `preview.changeset.promoted` audit row. A separate decision log would be a second source of truth that
 * can disagree with those rows — and the disagreement would be discovered exactly when it matters, at
 * promotion.
 *
 * **One scan, one revision.** `listForSnapshot` returns the shares *and* the revision they were judged
 * against, so the verdict, `stale`, the fingerprints and the promotion blockers cannot come from two reads
 * that a publish could separate. `governingEntry` is shared with `approvalForSnapshot`: a second copy of
 * "newest non-revoked decided share" is how the guard and the trace start disagreeing.
 *
 * **Attribution is read, not assumed.** A promotion is attributed from its audit row when an audit reader is
 * mounted; without one the step says `unattributed`. A trace that invents a name is not evidence.
 */

/**
 * The audit read the trace needs: the org's rows for one subject, newest-first or not (the trace sorts).
 *
 * `occurredAt` is **optional** on purpose: `EvidenceAuditEvent.occurredAt` is optional, so requiring it here
 * would make "pass `evidence.service.listAudit`" fail to compile — the one thing a handoff snippet must not
 * do. A row without it is ordered by `recordedAt`, which every audit row has.
 */
export type PreviewAuditReader = {
  listAudit(
    orgId: string,
    subjectType?: string,
    subjectId?: string,
  ): Promise<
    ReadonlyArray<{
      action: string;
      actorType: string;
      actorId?: string | null;
      metadata?: Record<string, unknown>;
      occurredAt?: Date;
      recordedAt: Date;
    }>
  >;
};

export type PreviewTraceDeps = {
  documents: Pick<PreviewShareStore, "getSnapshot" | "listSnapshotDocuments">;
  shares: {
    listForSnapshot(orgId: string, snapshotId: string): Promise<ReviewShareSnapshot>;
  };
  comments: Pick<PreviewCommentService, "counts" | "steps">;
  /** Optional: without it a promotion is reported `unattributed` (see the module docblock). */
  audit?: PreviewAuditReader;
};

/** The reviewer is the person behind a share link; the row records the issuer, not the viewer. */
const REVIEWER_LABEL = "Client reviewer";
/** A member's name is not in this domain's data; the role is the honest label (see `comments.ts`). */
const MEMBER_LABEL = "Agency member";
/** No row records who revoked a link or promoted a changeset without the audit reader; say so. */
const UNATTRIBUTED_LABEL = "unattributed";
/** The action the promotion guard writes. */
const PROMOTED_ACTION = "preview.changeset.promoted";

export function createPreviewTraceService(
  deps: PreviewTraceDeps,
  options: { now?: () => number } = {},
) {
  const now = options.now ?? Date.now;

  function reviewOf(entry: ReviewShareSnapshot["entries"][number]): PreviewTraceReview {
    return {
      shareId: entry.row.key,
      state: reviewShareStateOf(entry.record, now()),
      decision: entry.record.decision,
      decidedAt: entry.record.decidedAt,
      stale: entry.stale,
      issuedBy: entry.record.createdBy,
      audienceKey: entry.record.audienceKey,
      locale: entry.record.locale,
      expiresAt: entry.record.expiresAt,
      revokedAt: entry.record.revokedAt,
      lastViewedAt: entry.record.lastViewedAt,
    };
  }

  function reviewSteps(entry: ReviewShareSnapshot["entries"][number]): PreviewTraceStep[] {
    const steps: PreviewTraceStep[] = [
      {
        at: entry.record.createdAt,
        kind: "share_issued",
        // The issuer is a member id; the timeline names the role (the id stays machine-readable on the review).
        actor: MEMBER_LABEL,
        detail: `Review link for ${entry.record.path}`,
      },
    ];
    if (entry.record.lastViewedAt) {
      steps.push({
        at: entry.record.lastViewedAt,
        kind: "share_viewed",
        actor: REVIEWER_LABEL,
        detail: null,
      });
    }
    if (entry.record.decidedAt && entry.record.decision) {
      const fingerprint = entry.record.approvalFingerprint;
      steps.push({
        at: entry.record.decidedAt,
        kind: entry.record.decision,
        actor: REVIEWER_LABEL,
        detail: fingerprint
          ? `Revision ${fingerprint.slice(0, 12)}${entry.stale ? " — no longer the published changeset" : ""}`
          : "No approval revision: the reviewer asked for changes.",
      });
    }
    if (entry.record.revokedAt) {
      steps.push({
        at: entry.record.revokedAt,
        kind: "share_revoked",
        actor: UNATTRIBUTED_LABEL,
        detail: `Link ${entry.row.key.slice(0, 8)} revoked; the revoking member is not recorded.`,
      });
    }
    return steps;
  }

  function blockersOf(
    entry: ReviewShareSnapshot["entries"][number] | null,
    state: string,
    truncated: boolean,
  ): PreviewTraceBlocker[] {
    const blockers: PreviewTraceBlocker[] = [];
    if (state !== "open") {
      blockers.push({
        code: "changeset_closed",
        message: `This changeset is ${state}; it cannot be promoted again.`,
      });
    }
    // A truncated revision means the hash cannot cover every row: freshness is unverifiable, not proven.
    if (truncated) {
      blockers.push({
        code: "fingerprint_truncated",
        message:
          "This changeset is larger than the revision cap, so its approval cannot be verified against every document.",
      });
    } else if (!entry) {
      blockers.push({
        code: "no_approval",
        message: "No reviewer has decided on this changeset yet.",
      });
    } else if (entry.record.decision === "changes_requested") {
      blockers.push({
        code: "changes_requested",
        message:
          "The reviewer asked for changes; promoting now would ignore that decision. Publish a new changeset or get a new approval.",
      });
    } else if (entry.stale) {
      blockers.push({
        code: "stale_approval",
        message:
          "The changeset was republished after it was approved, so the approval no longer describes what is published to preview.",
      });
    }
    return blockers;
  }

  /**
   * The promotion step, attributed from the audit row the promote guard writes.
   *
   * `snapshot.promotedAt` is the state fact (when the changeset became live); the audit row is the actor
   * fact. Reading it is best-effort: a failed read must not fail the whole trace, and the step then says the
   * actor is not reported rather than guessing one.
   */
  async function promotionStep(
    orgId: string,
    snapshot: { id: string; promotedAt: Date | null },
  ): Promise<PreviewTraceStep | null> {
    if (!snapshot.promotedAt) return null;
    const at = snapshot.promotedAt.toISOString();
    const step = (actor: string, detail: string): PreviewTraceStep => ({
      at,
      kind: "changeset_promoted",
      actor,
      detail,
    });
    if (!deps.audit) {
      return step(
        UNATTRIBUTED_LABEL,
        "Promoted to live. No audit reader is mounted, so the actor is not reported.",
      );
    }
    let rows: Awaited<ReturnType<PreviewAuditReader["listAudit"]>>;
    try {
      rows = await deps.audit.listAudit(orgId, "content_snapshot", snapshot.id);
    } catch (cause) {
      noteSwallowed("preview.trace#audit", cause);
      return step(
        UNATTRIBUTED_LABEL,
        "Promoted to live. The audit read failed, so the actor is not reported.",
      );
    }
    const promoted = rows
      .filter((row) => row.action === PROMOTED_ACTION)
      // `occurredAt` is optional in the audit record; `recordedAt` is not, so the order is always total.
      .sort(
        (a, b) =>
          (b.occurredAt ?? b.recordedAt).getTime() - (a.occurredAt ?? a.recordedAt).getTime(),
      )[0];
    if (!promoted) {
      return step(
        UNATTRIBUTED_LABEL,
        "Promoted to live. No promotion audit row was found, so the actor is not recorded.",
      );
    }
    const accepted = Array.isArray(promoted.metadata?.blockersAcknowledged)
      ? promoted.metadata.blockersAcknowledged.filter(
          (code): code is string => typeof code === "string",
        )
      : [];
    const by = promoted.actorType === "user" ? MEMBER_LABEL : promoted.actorType;
    const detail =
      accepted.length > 0
        ? `Promoted to live by ${promoted.actorId ?? "an unreported actor"}, accepting: ${accepted.join(", ")}.`
        : `Promoted to live by ${promoted.actorId ?? "an unreported actor"}.`;
    return step(by, detail);
  }

  return {
    /**
     * Why this changeset is in the state it is, for the promotion that is about to happen — or the reason
     * it must not. `null` means the changeset does not exist for this tenant.
     */
    async trace(orgId: string, snapshotId: string): Promise<PreviewDecisionTrace | null> {
      const snapshot = await deps.documents.getSnapshot(orgId, snapshotId);
      if (!snapshot) return null;

      // One scan: shares, staleness and the revision they were judged against.
      const { entries, revision } = await deps.shares.listForSnapshot(orgId, snapshotId);
      const governing = governingEntry(entries);
      const blockers = blockersOf(governing, snapshot.state, revision.truncated);
      const commentCounts = await deps.comments.counts(orgId, snapshotId, revision.pageKeys);

      const commentSteps = await deps.comments.steps(orgId, snapshotId);
      const promotion = await promotionStep(orgId, snapshot);
      const promotionSteps: PreviewTraceStep[] = promotion ? [promotion] : [];

      const timeline: PreviewTraceStep[] = [
        {
          at: snapshot.createdAt.toISOString(),
          kind: "changeset_created",
          actor: MEMBER_LABEL,
          detail: snapshot.label,
        },
      ];
      timeline.push(...entries.flatMap(reviewSteps), ...commentSteps, ...promotionSteps);
      timeline.sort((a, b) => {
        const at = Date.parse(a.at) - Date.parse(b.at);
        return at !== 0 ? at : a.kind.localeCompare(b.kind);
      });

      const approvedFingerprint = governing?.record.approvalFingerprint ?? null;

      return {
        changeset: {
          id: snapshot.id,
          label: snapshot.label,
          state: snapshot.state,
          createdBy: snapshot.createdBy,
          createdAt: snapshot.createdAt.toISOString(),
          promotedAt: snapshot.promotedAt ? snapshot.promotedAt.toISOString() : null,
        },
        revision: {
          approvedFingerprint,
          currentFingerprint: revision.fingerprint,
          // No approval means nothing matches: "matches" is a statement about an approval that exists.
          matches: approvedFingerprint !== null && approvedFingerprint === revision.fingerprint,
        },
        verdict: governing
          ? {
              shareId: governing.row.key,
              state: reviewShareStateOf(governing.record, now()),
              decision: governing.record.decision,
              decidedAt: governing.record.decidedAt,
              stale: governing.stale,
              issuedBy: governing.record.createdBy,
            }
          : null,
        reviews: entries.map(reviewOf),
        promotion: {
          allowed: blockers.length === 0,
          blockers,
          promotedAt: snapshot.promotedAt ? snapshot.promotedAt.toISOString() : null,
        },
        comments: commentCounts,
        timeline,
      };
    },
  };
}

export type PreviewTraceService = ReturnType<typeof createPreviewTraceService>;
