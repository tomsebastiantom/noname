import type {
  PreviewCommentAuthorKind,
  PreviewCommentDto,
  PreviewCommentList,
  PreviewTraceStep,
} from "@noname/contracts/edge";
import type { DocumentDTO } from "../../kernel/documents/ports/common";
import type { ContentSnapshotDTO } from "../../kernel/documents/ports/content";
import { canonicalLocale } from "./view-context";

/**
 * Per-section comments on a changeset (PREVIEW-IMPLEMENTATION-PLAN P4).
 *
 * **The aggregate is the changeset, and the anchor is an element, not a document.** A preview publish
 * upserts the preview row in place and a new changeset creates new row ids, so a comment keyed to a
 * document id would dangle on the first republish. `(snapshotId, elementId)` is stable, and `elementPath`
 * is the last known human location so a thread whose element disappeared can still be read.
 *
 * **Carry-forward and orphaning are reads, not writes.** A comment is never copied to a new changeset
 * (that would duplicate the thread and make "resolved" ambiguous across copies). Instead, reading the
 * thread for changeset Y considers comments made on Y *and* on earlier changesets for the same page, and
 * checks each anchor against Y's published layout: still there → shown as carried; gone → shown as
 * orphaned with its last known path. This is the P4 acceptance criterion ("survives a republish when the
 * element still exists; orphans when it does not") without a background writer that can silently rot.
 *
 * **Authorization is the route's job, and the author is the route's fact.** This service never accepts an
 * `authorId`/`authorKind` from a request body: the caller passes what it authenticated (a member's user id,
 * or the share row a reviewer's token resolved to). That is the same seam the approval uses.
 */

/** Every method a comment needs — no adapter, no drizzle import in the domain. */
export type PreviewCommentRow = {
  id: string;
  orgId: string;
  snapshotId: string;
  pageKey: string;
  elementId: string | null;
  elementPath: string | null;
  locale: string | null;
  body: string;
  authorKind: PreviewCommentAuthorKind;
  authorId: string;
  shareId: string | null;
  resolvedAt: Date | null;
  resolvedBy: string | null;
  createdAt: Date;
  updatedAt: Date;
};

export type NewPreviewComment = {
  orgId: string;
  snapshotId: string;
  pageKey: string;
  elementId: string | null;
  elementPath: string | null;
  locale: string | null;
  body: string;
  authorKind: PreviewCommentAuthorKind;
  authorId: string;
  shareId: string | null;
  createdAt?: Date;
};

export interface PreviewCommentStore {
  insertComment(input: NewPreviewComment): Promise<PreviewCommentRow>;
  /** Every comment on one page (or the changeset-level notes, when `pageKey` is ""). */
  listCommentsForPage(orgId: string, pageKey: string): Promise<PreviewCommentRow[]>;
  /** Every comment in one changeset — the trace's counts and the reviewer page. */
  listCommentsForSnapshot(orgId: string, snapshotId: string): Promise<PreviewCommentRow[]>;
  findComment(orgId: string, id: string): Promise<PreviewCommentRow | null>;
  /** `null` clears the resolution (reopen). */
  setResolved(
    orgId: string,
    id: string,
    resolved: { at: Date; by: string } | null,
  ): Promise<PreviewCommentRow | null>;
}

/** The changeset and layout reads a thread needs. Satisfied by the documents storage. */
export type PreviewCommentDocuments = {
  getSnapshot(orgId: string, id: string): Promise<ContentSnapshotDTO | null>;
  findSnapshotDocument(
    orgId: string,
    snapshotId: string,
    type: string,
    key: string,
    segment: string,
  ): Promise<DocumentDTO | null>;
};

/** A reviewer's credential, resolved by the route: which share wrote this comment. */
export type PreviewCommentAuthor =
  | { kind: "member"; id: string; shareId?: null }
  | { kind: "reviewer"; id: string; shareId: string };

const BODY_MAX = 4_000;
const PAGE_KEY_MAX = 200;
const ELEMENT_ID_MAX = 200;
const ELEMENT_PATH_MAX = 500;
/** The page key a changeset-level note is stored under; never a layout template name by construction. */
export const CHANGESET_NOTE_PAGE = "";

export function createPreviewCommentService(
  deps: { comments: PreviewCommentStore; documents: PreviewCommentDocuments },
  options: { now?: () => number } = {},
) {
  const now = options.now ?? Date.now;

  function toDto(
    row: PreviewCommentRow,
    extra: { orphaned: boolean; carriedFromSnapshotId: string | null },
  ): PreviewCommentDto {
    return {
      id: row.id,
      snapshotId: row.snapshotId,
      pageKey: row.pageKey,
      elementId: row.elementId,
      elementPath: row.elementPath,
      locale: row.locale,
      body: row.body,
      authorKind: row.authorKind,
      authorId: row.authorId,
      createdAt: row.createdAt.toISOString(),
      resolvedAt: row.resolvedAt ? row.resolvedAt.toISOString() : null,
      resolvedBy: row.resolvedBy,
      orphaned: extra.orphaned,
      carriedFromSnapshotId: extra.carriedFromSnapshotId,
    };
  }

  /**
   * The element keys a changeset published for one page.
   *
   * Read from the snapshot's own layout row, so "does this anchor still exist" is answered by the thing
   * the reviewer is looking at. A snapshot that did not publish this page has no answer — the empty set
   * fails closed (the thread is reported orphaned rather than silently assumed alive).
   */
  async function elementIds(
    orgId: string,
    snapshotId: string,
    pageKey: string,
    cache: Map<string, Set<string>>,
  ): Promise<Set<string>> {
    const key = `${snapshotId}\u0000${pageKey}`;
    const cached = cache.get(key);
    if (cached) return cached;
    let elements = new Set<string>();
    if (pageKey !== CHANGESET_NOTE_PAGE) {
      const layout = await deps.documents.findSnapshotDocument(
        orgId,
        snapshotId,
        "layout",
        pageKey,
        "default",
      );
      const data = (layout?.data ?? null) as { elements?: Record<string, unknown> } | null;
      elements = new Set(Object.keys(data?.elements ?? {}));
    }
    cache.set(key, elements);
    return elements;
  }

  /**
   * Annotate rows for reading against one changeset.
   *
   * A comment made on a **later** changeset is not shown: it did not exist when the requested version was
   * published, and showing it would tell a reviewer about a conversation that had not happened. Comments on
   * an **earlier** changeset are carried forward while their element still exists in the requested one.
   */
  async function annotate(
    orgId: string,
    target: ContentSnapshotDTO,
    rows: PreviewCommentRow[],
  ): Promise<PreviewCommentDto[]> {
    const elements = new Map<string, Set<string>>();
    const snapshots = new Map<string, ContentSnapshotDTO | null>([[target.id, target]]);
    const snapshotOf = async (id: string) => {
      if (!snapshots.has(id)) snapshots.set(id, await deps.documents.getSnapshot(orgId, id));
      return snapshots.get(id) ?? null;
    };
    const result: PreviewCommentDto[] = [];
    for (const row of rows) {
      const older = row.snapshotId !== target.id;
      if (older) {
        const source = await snapshotOf(row.snapshotId);
        // No row or a later changeset: the comment is not part of this version's thread.
        if (!source || source.createdAt.getTime() > target.createdAt.getTime()) continue;
      }
      const anchor = await elementIds(orgId, target.id, row.pageKey, elements);
      const orphaned = row.elementId !== null && !anchor.has(row.elementId);
      result.push(toDto(row, { orphaned, carriedFromSnapshotId: older ? row.snapshotId : null }));
    }
    // Stable order: oldest first (a thread reads forwards), id breaking a same-instant tie.
    return result.sort((a, b) => {
      const at = Date.parse(a.createdAt) - Date.parse(b.createdAt);
      return at !== 0 ? at : a.id.localeCompare(b.id);
    });
  }

  function countsOf(comments: PreviewCommentDto[]): PreviewCommentList["counts"] {
    let open = 0;
    let resolved = 0;
    let orphaned = 0;
    for (const comment of comments) {
      if (comment.resolvedAt) resolved += 1;
      else open += 1;
      if (comment.orphaned) orphaned += 1;
    }
    return { open, resolved, orphaned };
  }

  /** Trimmed text or null, with the length ceiling the contract enforces restated at the domain edge. */
  function textOrNull(value: unknown, max: number): string | null {
    if (typeof value !== "string") return null;
    const trimmed = value.trim();
    if (!trimmed || trimmed.length > max) return null;
    return trimmed;
  }

  return {
    /**
     * The thread a reviewer/editor sees for one changeset.
     *
     * `pageKey` empty (or omitted) means "the changeset-level notes only". A page request also includes the
     * changeset-level notes, because a reviewer writing "the whole hero is wrong" must not have their note
     * disappear from the editor simply because it has no element anchor.
     */
    async list(input: {
      orgId: string;
      snapshotId: string;
      pageKey?: string | null;
    }): Promise<PreviewCommentList | null> {
      const target = await deps.documents.getSnapshot(input.orgId, input.snapshotId);
      if (!target) return null;
      const pageKey = input.pageKey?.trim() ?? "";
      if (pageKey.length > PAGE_KEY_MAX) return null;

      const rows = [...(await deps.comments.listCommentsForPage(input.orgId, pageKey))];
      if (pageKey !== CHANGESET_NOTE_PAGE) {
        rows.push(...(await deps.comments.listCommentsForPage(input.orgId, CHANGESET_NOTE_PAGE)));
      }
      const comments = await annotate(input.orgId, target, rows);
      return { snapshotId: target.id, comments, counts: countsOf(comments) };
    },

    /**
     * Add a comment. `snapshotId` is resolved, not merely parsed: a well-formed id for a changeset that
     * does not exist or belongs to another tenant must not create an orphan row.
     *
     * A **promoted or discarded** changeset refuses new comments: the review it belonged to is over, and
     * accepting one would put a note into a conversation nobody can act on.
     */
    async add(input: {
      orgId: string;
      snapshotId: string;
      pageKey?: string | null;
      elementId?: string | null;
      elementPath?: string | null;
      locale?: string | null;
      body: string;
      author: PreviewCommentAuthor;
    }): Promise<
      | { kind: "ok"; comment: PreviewCommentDto }
      | { kind: "not_found" }
      | { kind: "closed" }
      | { kind: "invalid" }
    > {
      const target = await deps.documents.getSnapshot(input.orgId, input.snapshotId);
      if (!target) return { kind: "not_found" };
      if (target.state !== "open") return { kind: "closed" };

      const body = input.body.trim();
      if (!body || body.length > BODY_MAX) return { kind: "invalid" };
      const pageKey = input.pageKey?.trim() ?? "";
      if (pageKey.length > PAGE_KEY_MAX) return { kind: "invalid" };
      const elementId = textOrNull(input.elementId, ELEMENT_ID_MAX);
      if (input.elementId && !elementId) return { kind: "invalid" };
      const elementPath = textOrNull(input.elementPath, ELEMENT_PATH_MAX);
      let locale: string | null = null;
      if (input.locale !== null && input.locale !== undefined && input.locale !== "") {
        locale = canonicalLocale(input.locale);
        if (!locale) return { kind: "invalid" };
      }

      const row = await deps.comments.insertComment({
        orgId: input.orgId,
        snapshotId: target.id,
        pageKey,
        elementId,
        elementPath,
        locale,
        body,
        authorKind: input.author.kind,
        authorId: input.author.id,
        shareId: input.author.shareId ?? null,
        createdAt: new Date(now()),
      });
      const comments = await annotate(input.orgId, target, [row]);
      const dto = comments[0];
      // `annotate` can only drop a row for a later changeset, which a fresh insert never is.
      if (!dto) return { kind: "invalid" };
      return { kind: "ok", comment: dto };
    },

    /**
     * Resolve or reopen. Agency-only at the route (`content:draft_write`); the reviewer's token never
     * reaches here. Reopening is allowed because "resolved" is a conversation state, not a deletion.
     */
    async resolve(input: {
      orgId: string;
      id: string;
      resolved: boolean;
      actorId: string;
    }): Promise<
      { kind: "ok"; comment: PreviewCommentDto } | { kind: "not_found" } | { kind: "invalid" }
    > {
      const existing = await deps.comments.findComment(input.orgId, input.id);
      if (!existing) return { kind: "not_found" };
      const updated = await deps.comments.setResolved(
        input.orgId,
        input.id,
        input.resolved ? { at: new Date(now()), by: input.actorId } : null,
      );
      if (!updated) return { kind: "not_found" };
      const snapshot = await deps.documents.getSnapshot(input.orgId, updated.snapshotId);
      if (!snapshot) return { kind: "invalid" };
      const comments = await annotate(input.orgId, snapshot, [updated]);
      const dto = comments[0];
      if (!dto) return { kind: "invalid" };
      return { kind: "ok", comment: dto };
    },

    /** Open/resolved totals for one changeset — the trace's comment line. */
    async counts(orgId: string, snapshotId: string): Promise<{ open: number; resolved: number }> {
      const rows = await deps.comments.listCommentsForSnapshot(orgId, snapshotId);
      let open = 0;
      let resolved = 0;
      for (const row of rows) {
        if (row.resolvedAt) resolved += 1;
        else open += 1;
      }
      return { open, resolved };
    },

    /**
     * The comment half of the decision trace: when a thread opened, who opened it, and who resolved it.
     *
     * Excerpts are truncated because a trace is read as a timeline, not as the thread; the comment endpoint
     * is where the full body lives.
     */
    async steps(orgId: string, snapshotId: string): Promise<PreviewTraceStep[]> {
      const rows = await deps.comments.listCommentsForSnapshot(orgId, snapshotId);
      const steps: PreviewTraceStep[] = [];
      for (const row of rows) {
        steps.push({
          at: row.createdAt.toISOString(),
          kind: "comment_added",
          actor: authorLabel(row),
          detail: excerpt(row.body),
        });
        if (row.resolvedAt) {
          steps.push({
            at: row.resolvedAt.toISOString(),
            kind: "comment_resolved",
            actor: row.resolvedBy ?? "member",
            detail: excerpt(row.body),
          });
        }
      }
      return steps;
    },
  };
}

/** A readable attribution for a comment, derived from the stored author kind — never from the body. */
function authorLabel(row: PreviewCommentRow): string {
  return row.authorKind === "reviewer" ? "Client reviewer" : row.authorId;
}

function excerpt(body: string): string {
  const flat = body.replaceAll(/\s+/g, " ").trim();
  return flat.length > 120 ? `${flat.slice(0, 117)}…` : flat;
}

export type PreviewCommentService = ReturnType<typeof createPreviewCommentService>;
