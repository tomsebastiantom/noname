import { createHash, randomBytes } from "node:crypto";
import type { ReviewShareDecision, ReviewShareState } from "@noname/contracts/edge";
import { z } from "zod";
import type { DocumentStorage } from "../../kernel/documents/ports";
import type { DocumentDTO } from "../../kernel/documents/ports/common";
import { noteSwallowed } from "../../platform/swallowed";
import { openReviewShare, REVIEW_SHARE_TTL_MS, signReviewShare } from "./token";

/**
 * Review shares (PREVIEW-IMPLEMENTATION-PLAN P3, REVIEW-LINK-OPTIONS §5 option B).
 *
 * **Why a document row and not a new table.** The share needs six pieces of durable state — expiry,
 * revocation, the reviewer's decision, the hash it was taken against, who created it, when it was last
 * opened — so a stateless signed URL cannot express it (that is option A, rejected in the options doc:
 * "cannot revoke one link; cannot represent approved"). The repo's own schema documents the supported way
 * to add such a record without a migration: `documents` is polymorphic, "adding a type = one documentTypes
 * row + one handler; NO migration, NO new table", and the forms domain already stores its form and
 * frozen-version rows there this way (`FORM_DOCUMENT_TYPE`, `FORM_VERSION_DOCUMENT_TYPE`). A `review_share`
 * row reuses `DocumentRowStore` unchanged — create, find by `(org, type, key)`, update — so the preview
 * domain owns no adapter and the migration lane stays untouched.
 *
 * **What the row is not.** It is not a document draft: it is never published, never resolved, and never
 * appears in a content read, because every content read names its own `type`.
 */

export const REVIEW_SHARE_DOCUMENT_TYPE = "review_share";
const REVIEW_SHARE_SEGMENT = "default";
/** Snapshot fingerprints page through the preview environment; this is the repo's own list ceiling. */
const FINGERPRINT_PAGE_SIZE = 500;
const FINGERPRINT_MAX_ROWS = 5_000;
/** Page size and cap for "the approval that governs this changeset" — shares are few, but paging is explicit. */
const SHARE_LIST_PAGE_SIZE = 200;
const SHARE_LIST_MAX_ROWS = 2_000;

/** The document-row methods a share needs. No adapter, no new storage interface. */
export type PreviewShareStore = Pick<
  DocumentStorage,
  | "createDocument"
  | "findDocument"
  | "findSnapshotDocument"
  | "getSnapshot"
  | "listDocuments"
  | "updateDocument"
>;

/**
 * Stored share state. Kept as JSON `data`; the wire shape is `reviewShareStatusSchema` in the contracts.
 *
 * Parsed on every read rather than trusted: `documents.data` is free-form JSON, and a row written by an
 * older build, a manual edit or a bug must fail closed. In particular an unparseable `expiresAt` used to
 * mean "never expires" — a link outliving its row is the one failure a review link must not have.
 */
export const reviewShareRecordSchema = z.object({
  version: z.literal(1),
  snapshotId: z.string().min(1),
  audienceKey: z.string().nullable(),
  locale: z.string().nullable(),
  /** Storefront path the reviewer opens (`/`). Validated on the way in; never a full URL. */
  path: z.string(),
  decision: z.enum(["approved", "changes_requested"]).nullable(),
  decidedAt: z.iso.datetime().nullable(),
  /** Canonical hash of the snapshot at the moment of approval — the stale-approval guard. */
  approvalFingerprint: z.string().nullable(),
  revokedAt: z.iso.datetime().nullable(),
  lastViewedAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
  createdBy: z.string(),
});

export type ReviewShareRecord = z.infer<typeof reviewShareRecordSchema>;

export type ReviewShareStatus = {
  shareId: string;
  state: ReviewShareState;
  stale: boolean;
  expiresAt: string;
  snapshotId: string | null;
  audienceKey: string | null;
  locale: string | null;
  decision: ReviewShareDecision | null;
  decidedAt: string | null;
};

/**
 * The promote guard's answer.
 *
 * Deliberately **not** a status: the caller has to branch on two facts, and a single boolean invites the
 * wrong default. `decision` says what the reviewer said; `stale` says whether the changeset still matches
 * what they saw. Promotion is allowed only for `decision === "approved" && !stale` — a
 * `changes_requested` that is not stale is still not an approval, and an approval that is stale is no
 * longer true. An expired link's decision still governs: expiry ends the reviewer's access, not the review.
 */
export type ReviewApprovalVerdict = {
  decision: ReviewShareDecision;
  stale: boolean;
  decidedAt: string | null;
};

export type ShareLoadOutcome =
  | { kind: "ok"; row: DocumentDTO; record: ReviewShareRecord }
  | { kind: "invalid" }
  | { kind: "missing" }
  | { kind: "revoked" }
  | { kind: "expired" };

/**
 * One share as the decision trace reads it: the stored record, its row (for the id) and whether the
 * approval still describes the changeset. `stale` is derived — never stored — so it cannot go stale itself.
 */
export type ReviewShareTraceEntry = {
  row: DocumentDTO;
  record: ReviewShareRecord;
  stale: boolean;
};

const PATH_MAX = 512;
const SHARE_ORIGIN = "https://share.invalid";

/**
 * Same-origin, rooted, no scheme/host. A share link that can point elsewhere is an open redirect.
 *
 * Parsed rather than pattern-matched: `/\\evil.example` and `/\evil.example` normalise to another origin
 * because a backslash is a slash to the URL parser, and a pattern that only rejects `//` lets both through
 * into an `href`. The URL parser is the authority; the round-trip through it is what makes the answer
 * same-origin by construction.
 */
export function normalizeSharePath(value: unknown): string {
  if (typeof value !== "string") return "/";
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > PATH_MAX) return "/";
  // Control characters never belong in a path and exist only to confuse a header or a log. Checked by code
  // point rather than a character-class regex, which the lint policy forbids.
  for (const character of trimmed) {
    const code = character.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return "/";
  }
  // Rooted, or nothing: a bare "products" would resolve to "/products" and hide a typo, and a backslash
  // first character is a slash to the URL parser — which is how `\evil.example` becomes another origin.
  if (!trimmed.startsWith("/")) return "/";
  let parsed: URL;
  try {
    parsed = new URL(trimmed, SHARE_ORIGIN);
  } catch (cause) {
    noteSwallowed("preview.shares#path", cause);
    return "/";
  }
  if (parsed.origin !== SHARE_ORIGIN) return "/";
  if (!parsed.pathname.startsWith("/")) return "/";
  // The review context is the share's own (snapshot, audience, locale), signed in the session the link
  // hands out. A preview override left in the path would be an explicit request that outranks it — and, for
  // an anonymous reviewer, a 403. Strip them; keep every other query parameter and the hash.
  for (const parameter of ["edit", "previewAudience", "locale"]) {
    parsed.searchParams.delete(parameter);
  }
  return `${parsed.pathname}${parsed.search}${parsed.hash}`;
}

/** Parse a stored row, failing closed on anything the schema does not describe. */
export function parseReviewShareRecord(value: unknown): ReviewShareRecord | null {
  const parsed = reviewShareRecordSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/**
 * The derived lifecycle state of a stored share.
 *
 * Exported because the decision trace and the review page must read the same state the guard reads —
 * `revoked` and `expired` outrank the stored decision, and a second implementation of that order is how a
 * "approved" that outlives its link gets displayed as if it still governed.
 */
export function reviewShareStateOf(record: ReviewShareRecord, nowMs: number): ReviewShareState {
  if (record.revokedAt) return "revoked";
  if (Date.parse(record.expiresAt) <= nowMs) return "expired";
  return record.decision ?? "pending";
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function stableJson(value: unknown): string {
  // Deterministic key order: a fingerprint that changes because JSON.stringify reordered keys would make
  // every approval stale for no reason.
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${stableJson(entry)}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

/**
 * Canonical hash of what a snapshot publishes to preview.
 *
 * It covers the *set* of preview rows bound to the snapshot — identity, version and payload — so a
 * republish that changes any of them changes the hash, and an approval taken before it is stale. A
 * republish **upserts** the preview row in place (`publishToPreview`); it does not add a version and it
 * does not archive anything, which is why the payload is part of the hash and the row id alone is not
 * enough. `updated_at` and row ids are excluded: they change for reasons that are not content.
 *
 * **Cap.** The port has no snapshot-scoped list, so this pages the org's preview rows and filters in
 * memory: at most `FINGERPRINT_MAX_ROWS` (5 000) rows are fingerprinted. A larger changeset needs the
 * snapshot-scoped read this port does not have yet — recorded beside the guard rather than truncated
 * silently.
 */
export async function snapshotFingerprint(
  store: Pick<PreviewShareStore, "listDocuments">,
  orgId: string,
  snapshotId: string,
): Promise<string> {
  const byId = new Map<string, DocumentDTO>();
  for (let offset = 0; offset < FINGERPRINT_MAX_ROWS; offset += FINGERPRINT_PAGE_SIZE) {
    const page = await store.listDocuments(orgId, {
      environment: "preview",
      status: "published",
      limit: FINGERPRINT_PAGE_SIZE,
      offset,
    });
    for (const row of page) {
      if (row.snapshotId === snapshotId) byId.set(row.id, row);
    }
    if (page.length < FINGERPRINT_PAGE_SIZE) break;
  }
  // `listDocuments` has no ORDER BY, so a page boundary can shift between calls: de-duplicate by id and
  // sort, making the hash a function of the row *set* rather than of the page order.
  const rows = [...byId.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const canonical = rows
    .map((row) => [
      row.type,
      row.key,
      row.segment,
      String(row.version),
      sha256(stableJson(row.data)),
    ])
    .sort(([aType, aKey, aSegment], [bType, bKey, bSegment]) =>
      `${aType}\u0000${aKey}\u0000${aSegment}`.localeCompare(
        `${bType}\u0000${bKey}\u0000${bSegment}`,
      ),
    );
  return sha256(stableJson({ snapshotId, rows: canonical }));
}

export function createReviewShareService(
  store: PreviewShareStore,
  options: { now?: () => number } = {},
) {
  const now = options.now ?? Date.now;

  function toStatus(record: ReviewShareRecord, shareId: string, nowMs: number): ReviewShareStatus {
    return {
      shareId,
      state: reviewShareStateOf(record, nowMs),
      stale: false,
      expiresAt: record.expiresAt,
      snapshotId: record.snapshotId,
      audienceKey: record.audienceKey,
      locale: record.locale,
      decision: record.decision,
      decidedAt: record.decidedAt,
    };
  }

  async function load(token: string): Promise<ShareLoadOutcome> {
    const nowMs = now();
    const decoded = openReviewShare(token, nowMs);
    if (!decoded) return { kind: "invalid" };
    const row = await store.findDocument(
      decoded.orgId,
      REVIEW_SHARE_DOCUMENT_TYPE,
      decoded.shareId,
      REVIEW_SHARE_SEGMENT,
    );
    const record = row ? parseReviewShareRecord(row.data) : null;
    if (!row || !record) return { kind: "missing" };
    const state = reviewShareStateOf(record, nowMs);
    if (state === "revoked") return { kind: "revoked" };
    if (state === "expired") return { kind: "expired" };
    return { kind: "ok", row, record };
  }

  async function statusForRow(
    row: DocumentDTO,
    record: ReviewShareRecord,
  ): Promise<ReviewShareStatus> {
    const base = toStatus(record, row.key, now());
    if (record.decision !== "approved" || !record.approvalFingerprint) return base;
    const fingerprint = await snapshotFingerprint(store, row.orgId, record.snapshotId);
    return { ...base, stale: fingerprint !== record.approvalFingerprint };
  }

  /**
   * Every share issued against one changeset, newest decision first.
   *
   * Paged, not one capped read: a tenant with several changesets accumulates shares, and a single page
   * would miss the one that governs. `id` breaks a `decidedAt` tie so the answer cannot depend on page
   * order. Rows carrying an unparseable payload are dropped: `parseReviewShareRecord` fails closed.
   */
  async function scanShares(orgId: string, snapshotId: string): Promise<ReviewShareTraceEntry[]> {
    const byId = new Map<string, DocumentDTO>();
    for (let offset = 0; offset < SHARE_LIST_MAX_ROWS; offset += SHARE_LIST_PAGE_SIZE) {
      const page = await store.listDocuments(orgId, {
        type: REVIEW_SHARE_DOCUMENT_TYPE,
        limit: SHARE_LIST_PAGE_SIZE,
        offset,
      });
      for (const row of page) byId.set(row.id, row);
      if (page.length < SHARE_LIST_PAGE_SIZE) break;
    }
    const entries = [...byId.values()]
      .map((row) => ({ row, record: parseReviewShareRecord(row.data) }))
      .filter(
        (candidate): candidate is { row: DocumentDTO; record: ReviewShareRecord } =>
          candidate.record !== null && candidate.record.snapshotId === snapshotId,
      )
      .sort((a, b) => {
        // The decision is the later fact; an undecided share sorts by when it was issued.
        const aAt = Date.parse(a.record.decidedAt ?? a.record.createdAt);
        const bAt = Date.parse(b.record.decidedAt ?? b.record.createdAt);
        if (aAt !== bAt) return bAt - aAt;
        return a.row.id < b.row.id ? 1 : a.row.id > b.row.id ? -1 : 0;
      });
    // One fingerprint read for the whole set: each approved share compares against the same hash.
    const approved = entries.some((entry) => entry.record.approvalFingerprint !== null);
    const fingerprint = approved ? await snapshotFingerprint(store, orgId, snapshotId) : null;
    return entries.map((entry) => ({
      ...entry,
      stale:
        fingerprint !== null &&
        entry.record.approvalFingerprint !== null &&
        fingerprint !== entry.record.approvalFingerprint,
    }));
  }

  async function status(token: string): Promise<ReviewShareStatus | null> {
    const loaded = await load(token);
    if (loaded.kind !== "ok") return null;
    return statusForRow(loaded.row, loaded.record);
  }

  return {
    async create(input: {
      orgId: string;
      createdBy: string;
      snapshotId: string;
      audienceKey: string | null;
      locale: string | null;
      path: string;
      expiresInDays?: number;
    }): Promise<{ shareId: string; token: string; path: string; expiresAt: string }> {
      const nowMs = now();
      const ttlMs = (input.expiresInDays ?? REVIEW_SHARE_TTL_MS / 86_400_000) * 86_400_000;
      const shareId = randomBytes(18).toString("base64url");
      const record: ReviewShareRecord = {
        version: 1,
        snapshotId: input.snapshotId,
        audienceKey: input.audienceKey,
        locale: input.locale,
        path: normalizeSharePath(input.path),
        decision: null,
        decidedAt: null,
        approvalFingerprint: null,
        revokedAt: null,
        lastViewedAt: null,
        createdAt: new Date(nowMs).toISOString(),
        expiresAt: new Date(nowMs + ttlMs).toISOString(),
        createdBy: input.createdBy,
      };
      await store.createDocument({
        orgId: input.orgId,
        type: REVIEW_SHARE_DOCUMENT_TYPE,
        key: shareId,
        segment: REVIEW_SHARE_SEGMENT,
        data: record as unknown as Record<string, unknown>,
        status: "draft",
      });
      const token = signReviewShare({
        orgId: input.orgId,
        shareId,
        expiresAt: nowMs + ttlMs,
      });
      return { shareId, token, path: record.path, expiresAt: record.expiresAt };
    },

    load,

    /**
     * Best-effort view record. A failure here must never fail the reviewer's page.
     *
     * It re-reads the row and changes **only** `lastViewedAt`: the record captured when the page loaded may
     * already be stale, and writing it back whole would erase an approval that landed between the page load
     * and this write. `updateDocument` replaces `data` wholesale, so a partial field update is expressed as
     * "fresh read, one field changed", not as a patch.
     */
    async markViewed(orgId: string, shareId: string): Promise<void> {
      try {
        const row = await store.findDocument(
          orgId,
          REVIEW_SHARE_DOCUMENT_TYPE,
          shareId,
          REVIEW_SHARE_SEGMENT,
        );
        const record = row ? parseReviewShareRecord(row.data) : null;
        if (!row || !record) return;
        await store.updateDocument(orgId, row.id, {
          ...record,
          lastViewedAt: new Date(now()).toISOString(),
        });
      } catch (cause) {
        noteSwallowed("preview.shares#viewed", cause);
      }
    },

    /**
     * Record the reviewer's decision. Authorization is the token plus the row (not a client flag, not a
     * session): revoked and expired links never reach this line because `load` refuses them first.
     */
    async decide(
      token: string,
      decision: ReviewShareDecision,
    ): Promise<
      | { kind: "ok"; status: ReviewShareStatus }
      | { kind: "invalid" | "missing" | "revoked" | "expired" }
    > {
      const loaded = await load(token);
      if (loaded.kind !== "ok") return { kind: loaded.kind };
      const approvalFingerprint =
        decision === "approved"
          ? await snapshotFingerprint(store, loaded.row.orgId, loaded.record.snapshotId)
          : null;
      const next: ReviewShareRecord = {
        ...loaded.record,
        decision,
        decidedAt: new Date(now()).toISOString(),
        approvalFingerprint,
      };
      const updated = await store.updateDocument(
        loaded.row.orgId,
        loaded.row.id,
        next as unknown as Record<string, unknown>,
      );
      const record = parseReviewShareRecord(updated.data) ?? next;
      return { kind: "ok", status: await statusForRow(loaded.row, record) };
    },

    status,

    /**
     * The approval that governs one changeset, for the promote guard.
     *
     * PREVIEW-IMPLEMENTATION-PLAN P3: promoting a snapshot whose approval went stale needs an explicit
     * acknowledgement. That decision belongs to the promote route
     * (`domains/documents/http/routes/snapshots.ts`), which is outside this lane, but the *verdict* is this
     * domain's: a caller asks "is the approval for this changeset still true" and branches on two facts
     * (`ReviewApprovalVerdict`).
     *
     * Paged, not one capped read: a tenant with more than one changeset accumulates shares, and a single
     * page would miss the governing one and answer "no approval" for a changeset that has one. `id` breaks
     * a `decidedAt` tie so the answer cannot depend on page order. Revoked links are excluded; **expired**
     * ones are not — expiry ends the reviewer's access, not the review.
     */
    async approvalForSnapshot(
      orgId: string,
      snapshotId: string,
    ): Promise<ReviewApprovalVerdict | null> {
      const candidates = (await scanShares(orgId, snapshotId)).filter(
        (entry) => entry.record.revokedAt === null && entry.record.decision !== null,
      );
      const newest = candidates[0];
      if (!newest) return null;
      return {
        decision: newest.record.decision as ReviewShareDecision,
        stale: newest.stale,
        decidedAt: newest.record.decidedAt,
      };
    },

    /**
     * The whole review history of one changeset, for the decision trace.
     *
     * Unlike `approvalForSnapshot` this keeps revoked links and undecided shares: "a link was issued and
     * then revoked" is part of why a version is where it is, and a trace that hides it is a summary, not a
     * trace. Ordering and staleness come from the same scan, so trace and guard cannot disagree.
     */
    async listForSnapshot(orgId: string, snapshotId: string): Promise<ReviewShareTraceEntry[]> {
      return scanShares(orgId, snapshotId);
    },

    /**
     * Revocation is one update; the next read of the link 404s. The link itself cannot be un-revoked.
     *
     * Called by `POST /api/preview/share/:token/revoke` (editor, `content:draft_write`). The reviewer's
     * derived cookie is not revoked here — it is bounded by `REVIEW_SHARE_SESSION_TTL_MS` (ten minutes).
     * Returns the derived status of the row now that it is revoked, so the caller does not have to guess.
     */
    async revoke(orgId: string, shareId: string): Promise<ReviewShareStatus | null> {
      const row = await store.findDocument(
        orgId,
        REVIEW_SHARE_DOCUMENT_TYPE,
        shareId,
        REVIEW_SHARE_SEGMENT,
      );
      const record = row ? parseReviewShareRecord(row.data) : null;
      if (!row || !record) return null;
      const next: ReviewShareRecord = {
        ...record,
        revokedAt: record.revokedAt ?? new Date(now()).toISOString(),
      };
      const updated = await store.updateDocument(
        orgId,
        row.id,
        next as unknown as Record<string, unknown>,
      );
      return statusForRow(row, parseReviewShareRecord(updated.data) ?? next);
    },
  };
}

export type ReviewShareService = ReturnType<typeof createReviewShareService>;
