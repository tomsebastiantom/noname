import type {
  PreviewDecisionTrace,
  PreviewTraceBlocker,
  PreviewTraceReview,
  PreviewTraceStep,
} from "@noname/contracts/edge";
import type { PreviewCommentService } from "./comments";
import {
  type PreviewShareStore,
  type ReviewShareTraceEntry,
  reviewShareStateOf,
  snapshotFingerprint,
} from "./shares";

/**
 * The decision trace (PREVIEW-IMPLEMENTATION-PLAN P5, replacing impersonation).
 *
 * **Why derived, and not a new log.** Every fact this answers with already exists durably: the changeset
 * row (who published it, when, its state), the `review_share` rows (who issued the link, what the reviewer
 * decided, at which canonical fingerprint, whether it was revoked), and the comments. A separate decision
 * log would be a second source of truth that can disagree with those rows — and the disagreement would be
 * discovered exactly when it matters, at promotion. Deriving means the trace cannot drift from the guard:
 * `stale` here is the same `snapshotFingerprint` comparison `approvalForSnapshot` makes.
 *
 * **What it is not.** It is not an identity switch: it reads no token, holds no session, and renders
 * nothing as another user. That is the point of replacing impersonation — the question "why did this
 * version get promoted" is answered from recorded facts, never by becoming the person who promoted it.
 *
 * **The one fact nothing records.** The promote route
 * (`domains/documents/http/routes/snapshots.ts`) writes no audit row and no actor, so a promotion is
 * reported with `actor: "unattributed"` rather than guessed. That gap is reported to the integrator with a
 * wiring request; the trace shows the gap honestly instead of inventing a name.
 */

export type PreviewTraceDeps = {
  documents: Pick<PreviewShareStore, "getSnapshot" | "listDocuments">;
  shares: {
    listForSnapshot(orgId: string, snapshotId: string): Promise<ReviewShareTraceEntry[]>;
  };
  comments: Pick<PreviewCommentService, "counts" | "steps">;
};

/** The reviewer is the person behind a share link; the row records the issuer, not the viewer. */
const REVIEWER_LABEL = "Client reviewer";

export function createPreviewTraceService(
  deps: PreviewTraceDeps,
  options: { now?: () => number } = {},
) {
  const now = options.now ?? Date.now;

  function reviewOf(entry: ReviewShareTraceEntry): PreviewTraceReview {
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

  function reviewSteps(entry: ReviewShareTraceEntry): PreviewTraceStep[] {
    const steps: PreviewTraceStep[] = [
      {
        at: entry.record.createdAt,
        kind: "share_issued",
        actor: entry.record.createdBy,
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
          : null,
      });
    }
    if (entry.record.revokedAt) {
      steps.push({
        at: entry.record.revokedAt,
        kind: "share_revoked",
        actor: "Agency member",
        detail: `Link ${entry.row.key.slice(0, 8)} revoked`,
      });
    }
    return steps;
  }

  function blockersOf(entry: ReviewShareTraceEntry | null, state: string): PreviewTraceBlocker[] {
    const blockers: PreviewTraceBlocker[] = [];
    if (state !== "open") {
      blockers.push({
        code: "changeset_closed",
        message: `This changeset is ${state}; it cannot be promoted again.`,
      });
    }
    if (!entry) {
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

  return {
    /**
     * Why this changeset is in the state it is, for the promotion that is about to happen — or the reason
     * it must not. `null` means the changeset does not exist for this tenant.
     */
    async trace(orgId: string, snapshotId: string): Promise<PreviewDecisionTrace | null> {
      const snapshot = await deps.documents.getSnapshot(orgId, snapshotId);
      if (!snapshot) return null;

      const entries = await deps.shares.listForSnapshot(orgId, snapshotId);
      // Same hash the promote guard compares against; read once per trace rather than per share.
      const currentFingerprint = await snapshotFingerprint(deps.documents, orgId, snapshotId);
      // Revoked links do not govern: the agency took the credential back. An expired one still does —
      // expiry ends the reviewer's access, not the review.
      const governing =
        entries.find(
          (entry) => entry.record.revokedAt === null && entry.record.decision !== null,
        ) ?? null;

      const blockers = blockersOf(governing, snapshot.state);
      const commentCounts = await deps.comments.counts(orgId, snapshotId);

      const commentSteps = await deps.comments.steps(orgId, snapshotId);
      const promotionSteps: PreviewTraceStep[] = snapshot.promotedAt
        ? [
            {
              at: snapshot.promotedAt.toISOString(),
              kind: "changeset_promoted",
              actor: "unattributed",
              detail:
                "Promoted to live. The promote route records no actor, so the trace reports the gap instead of guessing.",
            },
          ]
        : [];

      const timeline: PreviewTraceStep[] = [
        {
          at: snapshot.createdAt.toISOString(),
          kind: "changeset_created",
          actor: snapshot.createdBy,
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
          currentFingerprint,
          // No approval means nothing matches: "matches" is a statement about an approval that exists.
          matches: approvedFingerprint !== null && approvedFingerprint === currentFingerprint,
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
