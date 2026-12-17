import type {
  PreviewCommentAuthorKind,
  PreviewCommentDto,
  PreviewTraceStep,
} from "@noname/contracts/edge";
import type { DocumentDTO } from "../../kernel/documents/ports/common";
import type { ContentSnapshotDTO } from "../../kernel/documents/ports/content";
import {
  type CursorCodec,
  cursorCodecFromEnv,
  pageFromRows,
} from "../../kernel/http/pagination";
import {
  PREVIEW_COMMENTS_CURSOR_KIND,
  previewCommentsFingerprint,
  type PreviewCommentCursorPosition,
} from "./pagination";
import { canonicalLocale } from "./view-context";

/**
 * Per-section comments on a changeset (PREVIEW-IMPLEMENTATION-PLAN P4).
 *
 * **The aggregate is the changeset, and the anchor is an element, not a document.** A preview publish
 * upserts the preview row in place and a new changeset creates new row ids, so a comment keyed to a
 * document id would dangle on the first republish. `(snapshotId, elementId)` is stable, and `elementPath`
 * is derived from the changeset's own layout at write time so a thread whose element disappeared can still
 * say where it was.
 *
 * **The stored layout payload is `{ spec: { root, elements } }`** (`layouts.service.ts`). Reading
 * `data.elements` finds nothing on a real row and marks every anchored comment orphaned — the tests caught
 * this only after the fixture was changed to the real shape, which is why `previewDocumentRow` now carries
 * `{ spec }`.
 *
 * **Carry-forward and orphaning are reads, not writes.** A comment is never copied to a new changeset
 * (that would duplicate the thread and make "resolved" ambiguous across copies). Reading the thread for
 * changeset Y considers comments made on Y *and* on earlier changesets for the same page, and checks each
 * anchor against Y's published layout: still there → shown as carried; gone → shown as orphaned.
 */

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
  /** Exact microsecond cursor key, read from Postgres for paged thread queries. */
  cursorCreatedAt?: string;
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
  /**
   * Comments for the given page keys ordered `created_at ASC, id ASC`. Without `page` it returns
   * every matching row (internal whole-thread aggregates); with `page` it returns at most `limit + 1`
   * rows after the keyset position `(cursorCreatedAt, id)`.
   */
  listCommentsForPage(
    orgId: string,
    pageKeys: readonly string[],
    page?: { limit: number; position: PreviewCommentCursorPosition | null },
  ): Promise<PreviewCommentRow[]>;
  /** Every comment in one changeset — the review page and the trace's carried-thread count. */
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
/** The page key a changeset-level note is stored under; never a layout template name by construction. */
export const CHANGESET_NOTE_PAGE = "";

/** The shape a stored layout's `data.spec` has: a root id and an element map. */
type LayoutElement = {
  type?: string;
  props?: Record<string, unknown>;
  children?: unknown;
};

export type LayoutSpec = {
  root?: string;
  elements?: Record<string, LayoutElement>;
};

/** Read `data.spec` — the *only* place a stored layout keeps its elements. */
export function layoutSpecOf(layout: DocumentDTO | null): LayoutSpec | null {
  const data = layout?.data as { spec?: LayoutSpec } | null;
  return data?.spec ?? null;
}

function elementIdsOf(spec: LayoutSpec | null): Set<string> {
  return new Set(Object.keys(spec?.elements ?? {}));
}

function childIdsOf(element: LayoutElement | undefined): string[] {
  const children = element?.children;
  if (Array.isArray(children)) return children.filter((id): id is string => typeof id === "string");
  if (typeof children === "string") return [children];
  return [];
}

function labelOf(element: LayoutElement): string {
  const props = element.props ?? {};
  for (const key of ["title", "heading", "label", "name", "text"]) {
    const value = props[key];
    if (typeof value === "string" && value.trim()) return value.trim().slice(0, 60);
  }
  return typeof element.type === "string" && element.type ? element.type : "element";
}

/**
 * A human path from the layout root to one element ("Hero › Heading").
 *
 * Derived from the changeset's own spec at write time, because a path the client types is a claim; this is
 * the only producer of `elementPath`, and it is what an orphan keeps after its element is deleted.
 */
export function elementPathOf(spec: LayoutSpec | null, elementId: string): string | null {
  const elements = spec?.elements;
  if (!elements || !spec?.root) return null;
  const stack: Array<{ id: string; parts: string[] }> = [{ id: spec.root, parts: [] }];
  const seen = new Set<string>();
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current || seen.has(current.id)) continue;
    seen.add(current.id);
    const element = elements[current.id];
    if (!element) continue;
    // The root is the page wrapper, not a section: it names the frame, so it is omitted from the path.
    const isRoot = current.id === spec.root;
    const path = isRoot ? current.parts : [...current.parts, labelOf(element)];
    if (current.id === elementId) return path.length > 0 ? path.join(" › ") : labelOf(element);
    const children = childIdsOf(element);
    for (let index = children.length - 1; index >= 0; index -= 1) {
      stack.push({ id: children[index] as string, parts: path });
    }
  }
  return null;
}

export function createPreviewCommentService(
  deps: { comments: PreviewCommentStore; documents: PreviewCommentDocuments },
  options: { now?: () => number; cursorCodec?: CursorCodec } = {},
) {
  const now = options.now ?? Date.now;
  let processCodec: CursorCodec | null = options.cursorCodec ?? null;
  const resolveCodec = (): CursorCodec => {
    if (!processCodec) processCodec = cursorCodecFromEnv();
    return processCodec;
  };
  // Only encode when a next page actually exists: a first/final page needs no key material.
  const lazyCodec: CursorCodec = {
    encode: (input) => resolveCodec().encode(input),
    decode: (token, binding) => resolveCodec().decode(token, binding),
  };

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
   * Is `source` a strictly later changeset than `target`?
   *
   * `createdAt` is the ordering fact, but two changesets can share a millisecond, so `id` breaks the tie.
   * A millisecond-only comparison would let a comment written on a later changeset be shown for an earlier
   * one whenever the timestamps coincide.
   */
  function isLaterSnapshot(source: ContentSnapshotDTO, target: ContentSnapshotDTO): boolean {
    const delta = source.createdAt.getTime() - target.createdAt.getTime();
    return delta !== 0 ? delta > 0 : source.id > target.id;
  }

  /**
   * The spec a changeset published for one page, or null when it published none.
   *
   * A snapshot that did not publish the page has no answer, so every anchored thread fails closed
   * (reported orphaned) rather than being assumed alive.
   */
  async function specOf(
    orgId: string,
    snapshotId: string,
    pageKey: string,
    cache: Map<string, LayoutSpec | null>,
  ): Promise<LayoutSpec | null> {
    const key = `${snapshotId}\u0000${pageKey}`;
    if (cache.has(key)) return cache.get(key) ?? null;
    let spec: LayoutSpec | null = null;
    if (pageKey !== CHANGESET_NOTE_PAGE) {
      const layout = await deps.documents.findSnapshotDocument(
        orgId,
        snapshotId,
        "layout",
        pageKey,
        "default",
      );
      spec = layoutSpecOf(layout);
    }
    cache.set(key, spec);
    return spec;
  }

  /** Rows plus their annotated DTOs for one target changeset. */
  async function annotate(
    orgId: string,
    target: ContentSnapshotDTO,
    rows: readonly PreviewCommentRow[],
  ): Promise<PreviewCommentDto[]> {
    const specs = new Map<string, LayoutSpec | null>();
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
        // No row, or a later changeset: the comment is not part of this version's thread.
        if (!source || isLaterSnapshot(source, target)) continue;
      }
      const spec = await specOf(orgId, target.id, row.pageKey, specs);
      const elements = elementIdsOf(spec);
      const orphaned = row.elementId !== null && !elements.has(row.elementId);
      result.push(toDto(row, { orphaned, carriedFromSnapshotId: older ? row.snapshotId : null }));
    }
    // Stable order: oldest first (a thread reads forwards), id breaking a same-instant tie.
    return result.sort((a, b) => {
      const at = Date.parse(a.createdAt) - Date.parse(b.createdAt);
      return at !== 0 ? at : a.id.localeCompare(b.id);
    });
  }

  /** Trimmed text or null, with the contract's ceiling restated at the domain edge. */
  function textOrNull(value: unknown, max: number): string | null {
    if (typeof value !== "string") return null;
    const trimmed = value.trim();
    if (!trimmed || trimmed.length > max) return null;
    return trimmed;
  }

  /** The thread a reviewer/editor sees for one changeset; `null` when the changeset is unknown. */
  async function list(input: {
    orgId: string;
    snapshotId: string;
    pageKey?: string | null;
  }): Promise<{
    snapshotId: string;
    comments: PreviewCommentDto[];
    counts: { open: number; resolved: number; orphaned: number };
  } | null> {
    const target = await deps.documents.getSnapshot(input.orgId, input.snapshotId);
    if (!target) return null;
    const pageKey = input.pageKey?.trim() ?? "";
    if (pageKey.length > PAGE_KEY_MAX) return null;

    const rows = await deps.comments.listCommentsForPage(
      input.orgId,
      pageKey !== CHANGESET_NOTE_PAGE ? [pageKey, CHANGESET_NOTE_PAGE] : [pageKey],
    );
    const comments = await annotate(input.orgId, target, rows);
    let open = 0;
    let resolved = 0;
    let orphaned = 0;
    for (const comment of comments) {
      if (comment.resolvedAt) resolved += 1;
      else open += 1;
      if (comment.orphaned) orphaned += 1;
    }
    return { snapshotId: target.id, comments, counts: { open, resolved, orphaned } };
  }

  /**
   * One standard cursor page of the annotated thread for a changeset + page.
   *
   * Rows are scanned in the store's `(created_at ASC, id ASC)` order in bounded batches; a row the
   * thread's carry-forward rules drop (a comment from a later changeset) simply consumes a batch slot
   * and the loop asks for the next batch. The cursor is built from the last returned row only.
   */
  async function listPage(input: {
    orgId: string;
    snapshotId: string;
    pageKey?: string | null;
    limit: number;
    position: PreviewCommentCursorPosition | null;
  }): Promise<{
    snapshotId: string;
    items: PreviewCommentDto[];
    nextCursor: string | null;
  } | null> {
    const target = await deps.documents.getSnapshot(input.orgId, input.snapshotId);
    if (!target) return null;
    const pageKey = input.pageKey?.trim() ?? "";
    if (pageKey.length > PAGE_KEY_MAX) return null;
    const pageKeys =
      pageKey !== CHANGESET_NOTE_PAGE ? [pageKey, CHANGESET_NOTE_PAGE] : [pageKey];
    const batchSize = Math.max(input.limit + 1, 50);
    const collected: Array<{
      dto: PreviewCommentDto;
      position: readonly [string, string];
    }> = [];
    let position = input.position;
    while (collected.length <= input.limit) {
      const rows = await deps.comments.listCommentsForPage(input.orgId, pageKeys, {
        limit: batchSize,
        position,
      });
      if (rows.length === 0) break;
      const annotated = await annotate(input.orgId, target, rows);
      const byId = new Map(rows.map((row) => [row.id, row]));
      for (const dto of annotated) {
        const row = byId.get(dto.id);
        if (!row) continue;
        collected.push({
          dto,
          position: [row.cursorCreatedAt ?? row.createdAt.toISOString(), row.id],
        });
        if (collected.length > input.limit) break;
      }
      if (collected.length > input.limit || rows.length < batchSize) break;
      const last = rows[rows.length - 1];
      if (!last) break;
      position = [last.cursorCreatedAt ?? last.createdAt.toISOString(), last.id];
    }
    const built = pageFromRows(
      collected.slice(0, input.limit + 1),
      input.limit,
      (entry) => entry.position,
      {
        codec: lazyCodec,
        kind: PREVIEW_COMMENTS_CURSOR_KIND,
        fingerprint: previewCommentsFingerprint(input.orgId, target.id, pageKey),
      },
    );
    return {
      snapshotId: target.id,
      items: built.items.map((entry) => entry.dto),
      nextCursor: built.nextCursor,
    };
  }

  return {
    list,
    listPage,

    /**
     * Add a comment. `snapshotId` is resolved, not merely parsed: a well-formed id for a changeset that
     * does not exist or belongs to another tenant must not create an orphan row.
     *
     * A **promoted or discarded** changeset refuses new comments (the review it belonged to is over), and
     * an anchored comment must point at an element the changeset actually published — the canvas may show
     * an unpublished draft, but a comment is about the version the reviewer can see.
     */
    async add(input: {
      orgId: string;
      snapshotId: string;
      pageKey?: string | null;
      elementId?: string | null;
      locale?: string | null;
      body: string;
      author: PreviewCommentAuthor;
    }): Promise<
      | { kind: "ok"; comment: PreviewCommentDto }
      | { kind: "not_found" }
      | { kind: "closed" }
      | { kind: "not_in_changeset" }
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
      if (elementId && pageKey === CHANGESET_NOTE_PAGE) return { kind: "invalid" };
      let locale: string | null = null;
      if (input.locale !== null && input.locale !== undefined && input.locale !== "") {
        locale = canonicalLocale(input.locale);
        if (!locale) return { kind: "invalid" };
      }

      let elementPath: string | null = null;
      if (elementId) {
        const spec = await specOf(input.orgId, target.id, pageKey, new Map());
        if (!elementIdsOf(spec).has(elementId)) return { kind: "not_in_changeset" };
        elementPath = elementPathOf(spec, elementId);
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
     * reaches here. Resolution records a **state**, not a location: an orphaned thread can still be
     * resolved — its element being gone does not leave the thread open forever.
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

    /**
     * Thread totals for a whole changeset: every page it published, plus its changeset-level notes.
     *
     * The duplicates are the notes (a page thread includes them), so the aggregation de-duplicates by id.
     * `carried` counts the threads written on an earlier changeset, which is the number an operator
     * actually wants when deciding whether an old objection still stands.
     */
    async counts(
      orgId: string,
      snapshotId: string,
      pageKeys: readonly string[],
    ): Promise<{ open: number; resolved: number; carried: number }> {
      const seen = new Map<string, PreviewCommentDto>();
      const pages = [...new Set([...pageKeys, CHANGESET_NOTE_PAGE])];
      for (const pageKey of pages) {
        const thread = await list({ orgId, snapshotId, pageKey });
        if (!thread) continue;
        for (const comment of thread.comments) seen.set(comment.id, comment);
      }
      let open = 0;
      let resolved = 0;
      let carried = 0;
      for (const comment of seen.values()) {
        if (comment.resolvedAt) resolved += 1;
        else open += 1;
        if (comment.carriedFromSnapshotId) carried += 1;
      }
      return { open, resolved, carried };
    },

    /**
     * Every thread written on this changeset, across its pages — the reviewer's read-only view.
     *
     * Scoped to the changeset the link approves (not carried threads from earlier versions): the reviewer
     * is being asked about this version, and the agency's editor is where the longer thread lives.
     */
    async allForSnapshot(orgId: string, snapshotId: string): Promise<PreviewCommentDto[]> {
      const target = await deps.documents.getSnapshot(orgId, snapshotId);
      if (!target) return [];
      return annotate(
        orgId,
        target,
        await deps.comments.listCommentsForSnapshot(orgId, snapshotId),
      );
    },

    /**
     * The comment half of the decision trace: when a thread opened, who opened it, and who resolved it.
     *
     * Excerpts are truncated because a trace is read as a timeline, not as the thread; the comment endpoint
     * is where the full body lives. Actors are roles ("Agency member" / "Client reviewer"), not raw user
     * ids: this domain has no users read model to turn a UUID into a name, and printing the UUID is worse
     * than naming the role.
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
            actor: "Agency member",
            detail: excerpt(row.body),
          });
        }
      }
      return steps;
    },
  };
}

/** A readable attribution derived from the stored author kind — never from the request body. */
export function commentAuthorLabel(row: { authorKind: PreviewCommentAuthorKind }): string {
  return row.authorKind === "reviewer" ? "Client reviewer" : "Agency member";
}

function authorLabel(row: PreviewCommentRow): string {
  return commentAuthorLabel(row);
}

function excerpt(body: string): string {
  const flat = body.replaceAll(/\s+/g, " ").trim();
  return flat.length > 120 ? `${flat.slice(0, 117)}…` : flat;
}

export type PreviewCommentService = ReturnType<typeof createPreviewCommentService>;
