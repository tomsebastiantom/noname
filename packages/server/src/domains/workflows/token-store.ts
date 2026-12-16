import { WORKFLOW_TOKEN_SCOPES } from "@noname/contracts/workflows";
import { z } from "zod";
import type { DocumentDTO } from "../../kernel/documents/ports/common";
import type { DocumentRowStore } from "../../kernel/documents/ports/document-row-store";

/**
 * Where a minted workflow token's **row** lives, and why it is a row at all.
 *
 * The envelope in `token.ts` proves the credential was minted here; it cannot prove it is still valid. Revocation,
 * a shortened life and "which tokens exist for this workflow" are durable facts, so they need durable state — the
 * same conclusion `preview/shares.ts` reached, and the repo already documents the supported way to add such a
 * record **without a migration**: `documents` is polymorphic ("adding a type = one documentTypes row + one
 * handler; NO migration, NO new table"), and the forms and preview domains both store their own row types there.
 *
 * So a token is a `workflow_token` document row:
 *
 * - `key` is the token id in the envelope (`j`), so the row lookup is a primary-key-shaped read per request;
 * - `data` is the record below, parsed on every read and **failing closed** if it does not parse (a row written by
 *   an older build or edited by hand must not become a forever-valid credential);
 * - `orgId` scopes the read, so a token id replayed against another tenant is a miss, not a hit (the row is what
 *   makes "cross-tenant" refuse even when the signature is intact).
 *
 * No migration, and no second store: `createDocumentWorkflowTokenStore` is the production adapter and
 * `createMemoryWorkflowTokenStore` is the test double, which is the same split every other port here has.
 *
 * Status is `published`: a credential in force is not a draft, and the documents lifecycle's draft/published
 * distinction has no third state that would mean "revoked" — `revokedAt` in the record is that state, because a
 * revoked row must still be readable to answer 401 REVOKED rather than 404 UNKNOWN.
 */

export const WORKFLOW_TOKEN_DOCUMENT_TYPE = "workflow_token";

/** One segment, like review shares: tokens are not content and have no `default`/alternate variants. */
const WORKFLOW_TOKEN_SEGMENT = "default";

/**
 * The stored record.
 *
 * Dates are ISO strings because the row's `data` is JSON — one shape on disk and on the wire, and no `Date` that
 * silently becomes a string in one adapter and stays a `Date` in another.
 */
export const workflowTokenRecordSchema = z.object({
  version: z.literal(1),
  orgId: z.string().min(1),
  /** The workflow ID (immutable), never its display name. */
  workflowId: z.string().min(1),
  scopes: z.array(z.enum(WORKFLOW_TOKEN_SCOPES)).min(1),
  createdBy: z.string(),
  createdAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
  revokedAt: z.iso.datetime().nullable(),
});

export type WorkflowTokenRecord = z.infer<typeof workflowTokenRecordSchema>;

/** Self-contained keyset position of the token list: `[createdAt, id]`, both ordered DESC. */
export type WorkflowTokenListCursorPosition = readonly [createdAt: string, id: string];

export interface WorkflowTokenPageRequest {
  limit: number;
  position: WorkflowTokenListCursorPosition | null;
}

/** A listed token plus the exact sort value the service encodes into the cursor. */
export interface WorkflowTokenListRow extends WorkflowTokenRecord {
  id: string;
  cursorCreatedAt: string;
}

/** The store a token service needs. Four operations: mint, look up, list, revoke. */
export interface WorkflowTokenStore {
  create(record: WorkflowTokenRecord & { id: string }): Promise<void>;
  /** `orgId` is part of the identity: a token id from another tenant is a miss. */
  find(orgId: string, id: string): Promise<WorkflowTokenRecord | null>;
  /**
   * One keyset page of this tenant's tokens ordered `createdAt DESC, id DESC`, returning at most
   * `limit + 1` valid rows. The extra row makes the service's `nextCursor` factual.
   */
  list(orgId: string, page: WorkflowTokenPageRequest): Promise<WorkflowTokenListRow[]>;
  /** Sets `revokedAt` once; a second call returns the row unchanged (idempotent). Null when it does not exist. */
  revoke(orgId: string, id: string, at: Date): Promise<WorkflowTokenRecord | null>;
}

/** The document-row methods a token store uses. Narrow on purpose: the adapter owns no adapter of its own. */
export type WorkflowTokenDocumentStore = Pick<
  DocumentRowStore,
  "createDocument" | "findDocument" | "updateDocument"
> & {
  /**
   * The store-side keyset read: token rows only, ordered by the record's displayed `createdAt`
   * (`data->>'createdAt'`) DESC and the token id (`key`) DESC, at most `limit + 1` rows.
   */
  listWorkflowTokenRows(
    orgId: string,
    page: { limit: number; position: WorkflowTokenListCursorPosition | null },
  ): Promise<Array<DocumentDTO & { cursorCreatedAt: string }>>;
};

function recordOf(row: DocumentDTO): WorkflowTokenRecord | null {
  const parsed = workflowTokenRecordSchema.safeParse(row.data);
  return parsed.success ? parsed.data : null;
}

/**
 * The production adapter: a `workflow_token` document row, read through the row store the composition root already
 * builds. An unparseable row reads as **missing**, which the token service refuses — fail closed, never "no
 * revocation recorded so it must be fine".
 */
export function createDocumentWorkflowTokenStore(
  storage: WorkflowTokenDocumentStore,
): WorkflowTokenStore {
  const data = (record: WorkflowTokenRecord): Record<string, unknown> => ({ ...record });

  return {
    async create(record) {
      await storage.createDocument({
        orgId: record.orgId,
        type: WORKFLOW_TOKEN_DOCUMENT_TYPE,
        key: record.id,
        segment: WORKFLOW_TOKEN_SEGMENT,
        status: "published",
        data: data(record),
      });
    },

    async find(orgId, id) {
      const row = await storage.findDocument(orgId, WORKFLOW_TOKEN_DOCUMENT_TYPE, id);
      return row ? recordOf(row) : null;
    },

    async list(orgId, page) {
      const collected: WorkflowTokenListRow[] = [];
      let position = page.position;
      for (;;) {
        const rows = await storage.listWorkflowTokenRows(orgId, { limit: page.limit, position });
        for (const row of rows) {
          const record = recordOf(row);
          if (record) {
            collected.push({ ...record, id: row.key, cursorCreatedAt: row.cursorCreatedAt });
          }
        }
        // An unreadable row is not a credential, but it must not consume a page slot and hide a
        // readable row behind it: continue after the last raw row considered until the page is
        // full or storage is exhausted.
        if (collected.length > page.limit || rows.length <= page.limit) break;
        const last = rows[rows.length - 1];
        if (!last) break;
        position = [last.cursorCreatedAt, last.key];
      }
      return collected.slice(0, page.limit + 1);
    },

    async revoke(orgId, id, at) {
      const row = await storage.findDocument(orgId, WORKFLOW_TOKEN_DOCUMENT_TYPE, id);
      if (!row) return null;
      const record = recordOf(row);
      if (!record) return null;
      // Idempotent: revoking twice keeps the first instant (the audit answer is when it stopped working).
      if (record.revokedAt) return record;
      const revoked: WorkflowTokenRecord = { ...record, revokedAt: at.toISOString() };
      await storage.updateDocument(orgId, row.id, data(revoked));
      return revoked;
    },
  };
}

/**
 * The in-memory store — the test double, and the explicit "no durable revocation" mode.
 *
 * It is **not** a dev fallback for production: a process restart forgets revocations, so a deployment that used it
 * would resurrect revoked credentials. `createWorkflowsDomain` therefore takes the store as an injected port and
 * the composition root decides; the routes answer 503 when it is absent rather than quietly verifying signatures
 * without checking revocation.
 */
export function createMemoryWorkflowTokenStore(): WorkflowTokenStore {
  const rows = new Map<string, WorkflowTokenRecord & { id: string }>();

  return {
    async create(record) {
      rows.set(`${record.orgId}:${record.id}`, { ...record });
    },

    async find(orgId, id) {
      const row = rows.get(`${orgId}:${id}`);
      return row ? { ...row } : null;
    },

    async list(orgId, page) {
      const position = page.position;
      return [...rows.values()]
        .filter((row) => row.orgId === orgId)
        .filter((row) =>
          position === null
            ? true
            : row.createdAt < position[0] ||
              (row.createdAt === position[0] && row.id < position[1]),
        )
        .sort(
          (a, b) =>
            (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0) ||
            (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
        )
        .slice(0, page.limit + 1)
        .map((row) => ({ ...row, cursorCreatedAt: row.createdAt }));
    },

    async revoke(orgId, id, at) {
      const key = `${orgId}:${id}`;
      const row = rows.get(key);
      if (!row) return null;
      if (row.revokedAt) return { ...row };
      const revoked: WorkflowTokenRecord = { ...row, revokedAt: at.toISOString() };
      rows.set(key, { ...revoked, id });
      return revoked;
    },
  };
}
