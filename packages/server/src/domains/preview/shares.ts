import { createHash, randomBytes } from "node:crypto";
import type { ReviewShareDecision, ReviewShareState } from "@noname/contracts/edge";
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

/** The document-row methods a share needs. No adapter, no new storage interface. */
export type PreviewShareStore = Pick<
  DocumentStorage,
  "createDocument" | "findDocument" | "listDocuments" | "updateDocument"
>;

/** Stored share state. Kept as JSON `data`; the wire shape is `reviewShareStatusSchema` in the contracts. */
export interface ReviewShareRecord {
  version: 1;
  snapshotId: string;
  audienceKey: string | null;
  locale: string | null;
  /** Storefront path the reviewer opens (`/`). Validated on the way in; never a full URL. */
  path: string;
  decision: ReviewShareDecision | null;
  decidedAt: string | null;
  /** Canonical hash of the snapshot at the moment of approval — the stale-approval guard. */
  approvalFingerprint: string | null;
  revokedAt: string | null;
  lastViewedAt: string | null;
  createdAt: string;
  expiresAt: string;
  createdBy: string;
}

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

export type ShareLoadOutcome =
  | { kind: "ok"; row: DocumentDTO; record: ReviewShareRecord }
  | { kind: "invalid" }
  | { kind: "missing" }
  | { kind: "revoked" }
  | { kind: "expired" };

const PATH_MAX = 512;

/** Same-origin, rooted, no scheme/host. A share link that can point elsewhere is an open redirect. */
export function normalizeSharePath(value: unknown): string {
  if (typeof value !== "string") return "/";
  const trimmed = value.trim();
  if (!trimmed?.startsWith("/") || trimmed.startsWith("//")) return "/";
  if (trimmed.length > PATH_MAX) return "/";
  // Control characters never belong in a path and exist only to confuse a header or a log. Checked by code
  // point rather than a character-class regex, which the lint policy forbids precisely because a control
  // character in source is invisible.
  for (const character of trimmed) {
    const code = character.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return "/";
  }
  return trimmed;
}

function isRecord(value: unknown): value is ReviewShareRecord {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    record.version === 1 &&
    typeof record.snapshotId === "string" &&
    typeof record.path === "string" &&
    typeof record.createdAt === "string" &&
    typeof record.expiresAt === "string" &&
    typeof record.createdBy === "string" &&
    (record.decision === null ||
      record.decision === "approved" ||
      record.decision === "changes_requested")
  );
}

function stateOf(record: ReviewShareRecord, now: number): ReviewShareState {
  if (record.revokedAt) return "revoked";
  if (Date.parse(record.expiresAt) <= now) return "expired";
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
 * republish that replaces any of them changes the hash, and an approval taken before it is stale. It does
 * not cover `updated_at` or row ids, which change for reasons that are not content.
 */
export async function snapshotFingerprint(
  store: Pick<PreviewShareStore, "listDocuments">,
  orgId: string,
  snapshotId: string,
): Promise<string> {
  const rows: DocumentDTO[] = [];
  for (let offset = 0; offset < FINGERPRINT_MAX_ROWS; offset += FINGERPRINT_PAGE_SIZE) {
    const page = await store.listDocuments(orgId, {
      environment: "preview",
      status: "published",
      limit: FINGERPRINT_PAGE_SIZE,
      offset,
    });
    for (const row of page) {
      if (row.snapshotId === snapshotId) rows.push(row);
    }
    if (page.length < FINGERPRINT_PAGE_SIZE) break;
  }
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
      state: stateOf(record, nowMs),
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
    if (!row || !isRecord(row.data)) return { kind: "missing" };
    const record = row.data;
    const state = stateOf(record, nowMs);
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

    /** Best-effort view record. A failure here must never fail the reviewer's page. */
    async markViewed(row: DocumentDTO, record: ReviewShareRecord): Promise<void> {
      try {
        await store.updateDocument(row.orgId, row.id, {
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
      const record = isRecord(updated.data) ? updated.data : next;
      return { kind: "ok", status: await statusForRow(loaded.row, record) };
    },

    status,

    /**
     * The approval that governs one changeset, for the promote guard.
     *
     * PREVIEW-IMPLEMENTATION-PLAN P3: promoting a snapshot whose approval went stale needs an explicit
     * acknowledgement. That decision belongs to the promote route (`domains/documents/http/routes/snapshots.ts`),
     * which is outside this lane, but the *verdict* is this domain's: a caller asks "is the approval for this
     * changeset still true" and gets an answer, instead of re-deriving the fingerprint.
     *
     * Returns the newest non-revoked share that recorded a decision for the snapshot, or null.
     */
    async approvalForSnapshot(
      orgId: string,
      snapshotId: string,
    ): Promise<ReviewShareStatus | null> {
      const rows = await store.listDocuments(orgId, {
        type: REVIEW_SHARE_DOCUMENT_TYPE,
        limit: FINGERPRINT_PAGE_SIZE,
      });
      const candidates = rows
        .filter((row) => isRecord(row.data))
        .map((row) => ({ row, record: row.data as unknown as ReviewShareRecord }))
        .filter(
          (candidate) =>
            candidate.record.snapshotId === snapshotId &&
            candidate.record.revokedAt === null &&
            candidate.record.decision !== null,
        )
        .sort(
          (a, b) => Date.parse(b.record.decidedAt ?? "") - Date.parse(a.record.decidedAt ?? ""),
        );
      const newest = candidates[0];
      return newest ? statusForRow(newest.row, newest.record) : null;
    },

    /** Revocation is one update; the next read of the link 404s. The link itself cannot be un-revoked. */
    async revoke(token: string): Promise<boolean> {
      const loaded = await load(token);
      if (loaded.kind !== "ok") return false;
      await store.updateDocument(loaded.row.orgId, loaded.row.id, {
        ...loaded.record,
        revokedAt: new Date(now()).toISOString(),
      });
      return true;
    },
  };
}

export type ReviewShareService = ReturnType<typeof createReviewShareService>;
