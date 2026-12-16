import type { CursorPage } from "@noname/contracts";
import {
  and,
  asc,
  desc,
  eq,
  getTableColumns,
  gt,
  gte,
  inArray,
  isNotNull,
  like,
  lt,
  notExists,
  notInArray,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import type { Database } from "../../../drizzle";
import type { AuditExecutor } from "../../../kernel/audit/ports";
import { ConflictError, NotFoundError } from "../../../kernel/errors/domain-error";
import { type CursorCodec, pageFromRows } from "../../../kernel/http/pagination";
import { nextAuditLink } from "../chain";
import { evidenceRecordIntegrityHash } from "../integrity";
import {
  EVIDENCE_AUDIT_CURSOR_KIND,
  EVIDENCE_LINKS_CURSOR_KIND,
  EVIDENCE_RECORDS_CURSOR_KIND,
  evidenceAuditFingerprint,
  evidenceCursorCodec,
  evidenceLinksFingerprint,
  evidenceRecordsFingerprint,
  PLATFORM_AUDIT_CURSOR_KIND,
  platformAuditFingerprint,
  type EvidencePageRequest,
} from "../pagination";
import type {
  EvidenceActivity,
  EvidenceActivityInput,
  EvidenceAuditEvent,
  EvidenceAuditInput,
  EvidenceAuditQuery,
  EvidenceLink,
  EvidenceLinkInput,
  EvidenceLinkQuery,
  EvidenceListQuery,
  EvidenceRecord,
  EvidenceRecordInput,
  EvidenceRecordQuery,
  EvidenceService,
} from "../ports";
import { evidenceActivities, evidenceAuditEvents, evidenceLinks, evidenceRecords } from "../schema";

const MAX_LIMIT = 100;

/** A duplicate without a resolvable idempotent row is a conflict, not a generic storage failure. */
function insertConflict(
  kind: string,
  input: { orgId?: string; type?: string; action?: string; idempotencyKey?: string | null },
): ConflictError {
  return new ConflictError(`Evidence ${kind} already exists`, {
    kind,
    orgId: input.orgId ?? null,
    type: input.type ?? null,
    action: input.action ?? null,
    idempotencyKey: input.idempotencyKey ?? null,
  });
}

export function createEvidencePostgresService(
  db: Database,
  options: { cursorCodec?: CursorCodec } = {},
): EvidenceService {
  const resolveCursorCodec = () => options.cursorCodec ?? evidenceCursorCodec();
  const assertEndpoint = async (orgId: string, id: string) => {
    const [record] = await db
      .select({ id: evidenceRecords.id })
      .from(evidenceRecords)
      .where(and(eq(evidenceRecords.orgId, orgId), eq(evidenceRecords.id, id)))
      .limit(1);
    if (record) return;
    const [activity] = await db
      .select({ id: evidenceActivities.id })
      .from(evidenceActivities)
      .where(and(eq(evidenceActivities.orgId, orgId), eq(evidenceActivities.id, id)))
      .limit(1);
    if (!activity) throw new NotFoundError("Evidence link endpoint", id);
  };

  const appendAudit = async (tx: AuditExecutor, input: EvidenceAuditInput) => {
    const occurredAt = input.occurredAt ?? new Date();
    const metadata = input.metadata ?? {};
    // One writer per org: the read of the chain head and the insert of the next link must not interleave.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${input.orgId}))`);

    const [head] = await tx
      .select({ sequence: evidenceAuditEvents.sequence, hash: evidenceAuditEvents.hash })
      .from(evidenceAuditEvents)
      .where(
        and(eq(evidenceAuditEvents.orgId, input.orgId), isNotNull(evidenceAuditEvents.sequence)),
      )
      .orderBy(desc(evidenceAuditEvents.sequence))
      .limit(1);

    const link = nextAuditLink(
      head?.sequence != null && head.hash ? { sequence: head.sequence, hash: head.hash } : null,
      {
        orgId: input.orgId,
        action: input.action,
        actorType: input.actorType,
        actorId: input.actorId ?? null,
        subjectType: input.subjectType,
        subjectId: input.subjectId,
        reason: input.reason ?? null,
        metadata,
        occurredAt,
        correlationId: input.correlationId ?? null,
        idempotencyKey: input.idempotencyKey ?? null,
      },
    );

    const [inserted] = await tx
      .insert(evidenceAuditEvents)
      .values({
        ...input,
        metadata,
        occurredAt,
        sequence: link.sequence,
        prevHash: link.prevHash,
        hash: link.hash,
      })
      .onConflictDoNothing()
      .returning();

    if (inserted) return mapAudit(inserted);
    if (!input.idempotencyKey) throw insertConflict("audit", input);

    const [existing] = await tx
      .select()
      .from(evidenceAuditEvents)
      .where(
        and(
          eq(evidenceAuditEvents.orgId, input.orgId),
          eq(evidenceAuditEvents.action, input.action),
          eq(evidenceAuditEvents.idempotencyKey, input.idempotencyKey),
        ),
      )
      .limit(1);
    if (!existing) throw insertConflict("audit", input);
    return mapAudit(existing);
  };

  const listRecordsPage = async (
    query: EvidenceRecordQuery,
    page: EvidencePageRequest,
  ): Promise<CursorPage<EvidenceRecord>> => {
    const conditions = [eq(evidenceRecords.orgId, query.orgId)];
    if (query.type) conditions.push(eq(evidenceRecords.type, query.type));
    if (query.subjectType) conditions.push(eq(evidenceRecords.subjectType, query.subjectType));
    if (query.subjectId) conditions.push(eq(evidenceRecords.subjectId, query.subjectId));
    if (query.correlationId) {
      conditions.push(eq(evidenceRecords.correlationId, query.correlationId));
    }
    // Permission-derived exclusions run in SQL before the page boundary, so a page is never
    // shortened by dropping already-sliced rows in memory.
    if (query.excludeTypes?.length) {
      conditions.push(notInArray(evidenceRecords.type, query.excludeTypes));
    }
    if (query.excludeSubjectTypes?.length) {
      conditions.push(notInArray(evidenceRecords.subjectType, query.excludeSubjectTypes));
    }
    if (page.position) {
      conditions.push(
        sql`(${evidenceRecords.recordedAt}, ${evidenceRecords.id}) < (${page.position[0]}::timestamp, ${page.position[1]}::uuid)`,
      );
    }
    const rows = await db
      .select({
        ...getTableColumns(evidenceRecords),
        cursorRecordedAt: sql<string>`to_char(${evidenceRecords.recordedAt}, 'YYYY-MM-DD"T"HH24:MI:SS.US')`,
      })
      .from(evidenceRecords)
      .where(and(...conditions))
      .orderBy(desc(evidenceRecords.recordedAt), desc(evidenceRecords.id))
      .limit(page.limit + 1);
    const built =
      rows.length <= page.limit
        ? { items: rows, nextCursor: null }
        : pageFromRows(
            rows,
            page.limit,
            (row) => [row.cursorRecordedAt, row.id] as const,
            {
              codec: resolveCursorCodec(),
              kind: EVIDENCE_RECORDS_CURSOR_KIND,
              fingerprint: evidenceRecordsFingerprint(query),
            },
          );
    return {
      items: built.items.map(({ cursorRecordedAt: _cursor, ...row }) => mapRecord(row)),
      nextCursor: built.nextCursor,
    };
  };

  const listAuditPage = async (
    orgId: string,
    query: {
      subjectType?: string;
      subjectId?: string;
      excludeSubjectTypes?: string[];
    },
    page: EvidencePageRequest,
  ): Promise<CursorPage<EvidenceAuditEvent>> => {
    const conditions = [eq(evidenceAuditEvents.orgId, orgId)];
    if (query.subjectType) conditions.push(eq(evidenceAuditEvents.subjectType, query.subjectType));
    if (query.subjectId) conditions.push(eq(evidenceAuditEvents.subjectId, query.subjectId));
    if (query.excludeSubjectTypes?.length) {
      conditions.push(notInArray(evidenceAuditEvents.subjectType, query.excludeSubjectTypes));
    }
    if (page.position) {
      conditions.push(
        sql`(${evidenceAuditEvents.recordedAt}, ${evidenceAuditEvents.id}) < (${page.position[0]}::timestamp, ${page.position[1]}::uuid)`,
      );
    }
    const rows = await db
      .select({
        ...getTableColumns(evidenceAuditEvents),
        cursorRecordedAt: sql<string>`to_char(${evidenceAuditEvents.recordedAt}, 'YYYY-MM-DD"T"HH24:MI:SS.US')`,
      })
      .from(evidenceAuditEvents)
      .where(and(...conditions))
      .orderBy(desc(evidenceAuditEvents.recordedAt), desc(evidenceAuditEvents.id))
      .limit(page.limit + 1);
    const built =
      rows.length <= page.limit
        ? { items: rows, nextCursor: null }
        : pageFromRows(
            rows,
            page.limit,
            (row) => [row.cursorRecordedAt, row.id] as const,
            {
              codec: resolveCursorCodec(),
              kind: EVIDENCE_AUDIT_CURSOR_KIND,
              fingerprint: evidenceAuditFingerprint(query),
            },
          );
    return {
      items: built.items.map(({ cursorRecordedAt: _cursor, ...row }) => mapAudit(row)),
      nextCursor: built.nextCursor,
    };
  };

  const listAuditAcrossPage = async (
    query: EvidenceAuditQuery,
    page: EvidencePageRequest,
  ): Promise<CursorPage<EvidenceAuditEvent>> => {
    const conditions = [];
    if (query.orgId) conditions.push(eq(evidenceAuditEvents.orgId, query.orgId));
    if (query.action) conditions.push(eq(evidenceAuditEvents.action, query.action));
    if (query.actionPrefix)
      conditions.push(like(evidenceAuditEvents.action, `${query.actionPrefix}%`));
    if (query.actorType) conditions.push(eq(evidenceAuditEvents.actorType, query.actorType));
    if (query.actorId) conditions.push(eq(evidenceAuditEvents.actorId, query.actorId));
    if (query.subjectType)
      conditions.push(eq(evidenceAuditEvents.subjectType, query.subjectType));
    if (query.subjectId) conditions.push(eq(evidenceAuditEvents.subjectId, query.subjectId));
    if (query.from) conditions.push(gte(evidenceAuditEvents.recordedAt, query.from));
    if (query.to) conditions.push(lt(evidenceAuditEvents.recordedAt, query.to));
    if (page.position) {
      conditions.push(
        sql`(${evidenceAuditEvents.recordedAt}, ${evidenceAuditEvents.id}) < (${page.position[0]}::timestamp, ${page.position[1]}::uuid)`,
      );
    }
    const rows = await db
      .select({
        ...getTableColumns(evidenceAuditEvents),
        cursorRecordedAt: sql<string>`to_char(${evidenceAuditEvents.recordedAt}, 'YYYY-MM-DD"T"HH24:MI:SS.US')`,
      })
      .from(evidenceAuditEvents)
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(desc(evidenceAuditEvents.recordedAt), desc(evidenceAuditEvents.id))
      .limit(page.limit + 1);
    const built =
      rows.length <= page.limit
        ? { items: rows, nextCursor: null }
        : pageFromRows(
            rows,
            page.limit,
            (row) => [row.cursorRecordedAt, row.id] as const,
            {
              codec: resolveCursorCodec(),
              kind: PLATFORM_AUDIT_CURSOR_KIND,
              fingerprint: platformAuditFingerprint(query),
            },
          );
    return {
      items: built.items.map(({ cursorRecordedAt: _cursor, ...row }) => mapAudit(row)),
      nextCursor: built.nextCursor,
    };
  };

  const listLinksPage = async (
    orgId: string,
    recordId: string,
    query: EvidenceLinkQuery,
    page: EvidencePageRequest,
  ): Promise<CursorPage<EvidenceLink>> => {
    const conditions = [
      eq(evidenceLinks.orgId, orgId),
      // A link is visible from either endpoint. One predicate over both indexed columns keeps the
      // order and the page boundary in a single statement (a row touching the record twice counts once).
      or(eq(evidenceLinks.fromId, recordId), eq(evidenceLinks.toId, recordId))!,
    ];
    const hiddenRecordConditions: SQL[] = [];
    if (query.excludeRecordTypes?.length) {
      hiddenRecordConditions.push(
        inArray(evidenceRecords.type, query.excludeRecordTypes),
      );
    }
    if (query.excludeSubjectTypes?.length) {
      hiddenRecordConditions.push(
        inArray(evidenceRecords.subjectType, query.excludeSubjectTypes),
      );
    }
    if (hiddenRecordConditions.length > 0) {
      // A protected endpoint hidden from this caller hides the whole link, before the limit is applied.
      const hiddenAt = (endpoint: typeof evidenceLinks.fromId | typeof evidenceLinks.toId) =>
        db
          .select({ id: evidenceRecords.id })
          .from(evidenceRecords)
          .where(
            and(
              eq(evidenceRecords.orgId, orgId),
              eq(evidenceRecords.id, endpoint),
              or(...hiddenRecordConditions),
            ),
          );
      conditions.push(notExists(hiddenAt(evidenceLinks.fromId)));
      conditions.push(notExists(hiddenAt(evidenceLinks.toId)));
    }
    if (page.position) {
      conditions.push(
        sql`(${evidenceLinks.createdAt}, ${evidenceLinks.id}) < (${page.position[0]}::timestamp, ${page.position[1]}::uuid)`,
      );
    }
    const rows = await db
      .select({
        ...getTableColumns(evidenceLinks),
        cursorCreatedAt: sql<string>`to_char(${evidenceLinks.createdAt}, 'YYYY-MM-DD"T"HH24:MI:SS.US')`,
      })
      .from(evidenceLinks)
      .where(and(...conditions))
      .orderBy(desc(evidenceLinks.createdAt), desc(evidenceLinks.id))
      .limit(page.limit + 1);
    const built =
      rows.length <= page.limit
        ? { items: rows, nextCursor: null }
        : pageFromRows(
            rows,
            page.limit,
            (row) => [row.cursorCreatedAt, row.id] as const,
            {
              codec: resolveCursorCodec(),
              kind: EVIDENCE_LINKS_CURSOR_KIND,
              fingerprint: evidenceLinksFingerprint(recordId),
            },
          );
    return {
      items: built.items.map(({ cursorCreatedAt: _cursor, ...row }) => mapLink(row)),
      nextCursor: built.nextCursor,
    };
  };

  return {
    async appendRecord(input) {
      const occurredAt = input.occurredAt ?? new Date();
      const [inserted] = await db
        .insert(evidenceRecords)
        .values({
          ...input,
          schemaVersion: input.schemaVersion ?? 1,
          occurredAt,
          // Computed at write so a stored row can be checked for tampering later.
          integrityHash:
            input.integrityHash ??
            evidenceRecordIntegrityHash({
              ...input,
              occurredAt,
            }),
        })
        .onConflictDoNothing()
        .returning();
      if (inserted) return mapRecord(inserted);
      if (!input.idempotencyKey) throw insertConflict("record", input);
      const [existing] = await db
        .select()
        .from(evidenceRecords)
        .where(
          and(
            eq(evidenceRecords.orgId, input.orgId),
            eq(evidenceRecords.type, input.type),
            eq(evidenceRecords.idempotencyKey, input.idempotencyKey),
          ),
        )
        .limit(1);
      if (!existing) throw insertConflict("record", input);
      return mapRecord(existing);
    },

    async appendActivity(input) {
      for (const recordId of [...(input.inputRecordIds ?? []), ...(input.outputRecordIds ?? [])]) {
        await assertEndpoint(input.orgId, recordId);
      }
      const [inserted] = await db
        .insert(evidenceActivities)
        .values({
          ...input,
          inputRecordIds: input.inputRecordIds ?? [],
          outputRecordIds: input.outputRecordIds ?? [],
          data: input.data ?? {},
          occurredAt: input.occurredAt ?? new Date(),
        })
        .onConflictDoNothing()
        .returning();
      if (inserted) return mapActivity(inserted);
      if (!input.idempotencyKey) throw insertConflict("activity", input);
      const [existing] = await db
        .select()
        .from(evidenceActivities)
        .where(
          and(
            eq(evidenceActivities.orgId, input.orgId),
            eq(evidenceActivities.type, input.type),
            eq(evidenceActivities.idempotencyKey, input.idempotencyKey),
          ),
        )
        .limit(1);
      if (!existing) throw insertConflict("activity", input);
      return mapActivity(existing);
    },

    async link(input) {
      await assertEndpoint(input.orgId, input.fromId);
      await assertEndpoint(input.orgId, input.toId);
      const [inserted] = await db
        .insert(evidenceLinks)
        .values({ ...input, metadata: input.metadata ?? {} })
        .onConflictDoNothing()
        .returning();
      if (inserted) return mapLink(inserted);
      const [existing] = await db
        .select()
        .from(evidenceLinks)
        .where(
          and(
            eq(evidenceLinks.orgId, input.orgId),
            eq(evidenceLinks.fromId, input.fromId),
            eq(evidenceLinks.toId, input.toId),
            eq(evidenceLinks.relation, input.relation),
          ),
        )
        .limit(1);
      if (!existing) throw insertConflict("link", input);
      return mapLink(existing);
    },

    async audit(input) {
      return db.transaction((tx) => appendAudit(tx, input));
    },

    async auditInTransaction(tx, input) {
      return appendAudit(tx, input);
    },

    async listRecords(query) {
      // Internal top-N read: one bounded first page, never a browsable pagination API.
      const limit = Math.min(Math.max(query.limit ?? 50, 1), MAX_LIMIT);
      const page = await listRecordsPage(query, { limit, position: null });
      return page.items;
    },

    listRecordsPage,

    async findRecord(orgId, recordId) {
      const [row] = await db
        .select()
        .from(evidenceRecords)
        .where(and(eq(evidenceRecords.orgId, orgId), eq(evidenceRecords.id, recordId)))
        .limit(1);
      return row ? mapRecord(row) : null;
    },

    listLinksPage,

    async listAudit(orgId, subjectType, subjectId) {
      // Internal bounded top-N read (admin overview, previews); not the browser pagination API.
      const page = await listAuditPage(
        orgId,
        {
          ...(subjectType ? { subjectType } : {}),
          ...(subjectId ? { subjectId } : {}),
        },
        { limit: MAX_LIMIT, position: null },
      );
      return page.items;
    },

    listAuditPage,

    /**
     * Cross-org audit query — the platform audit surface only.
     *
     * Every filter is optional except the cap: with no `orgId` this deliberately spans all tenants, which is
     * exactly what a tenant-scoped token must never be able to do. The route guards that; this method does not
     * pretend to.
     */
    async listAuditChainPage(orgId, afterSequence, limit) {
      const rows = await db
        .select()
        .from(evidenceAuditEvents)
        .where(
          and(
            eq(evidenceAuditEvents.orgId, orgId),
            isNotNull(evidenceAuditEvents.sequence),
            gt(evidenceAuditEvents.sequence, afterSequence),
          ),
        )
        .orderBy(asc(evidenceAuditEvents.sequence))
        .limit(Math.min(Math.max(limit, 1), MAX_LIMIT));
      return rows.map(mapAudit);
    },

    async listAuditAcross(query) {
      // Internal bounded top-N read; the platform audit HTTP route uses the cursor page method.
      const limit = Math.min(Math.max(query.limit ?? 200, 1), MAX_LIMIT);
      const page = await listAuditAcrossPage(query, { limit, position: null });
      return page.items;
    },

    listAuditAcrossPage,
  };
}

function mapRecord(row: typeof evidenceRecords.$inferSelect): EvidenceRecord {
  return row as EvidenceRecord;
}
function mapActivity(row: typeof evidenceActivities.$inferSelect): EvidenceActivity {
  return row as EvidenceActivity;
}
function mapLink(row: typeof evidenceLinks.$inferSelect): EvidenceLink {
  return row as EvidenceLink;
}
function mapAudit(row: typeof evidenceAuditEvents.$inferSelect): EvidenceAuditEvent {
  return row as EvidenceAuditEvent;
}

export type EvidencePostgresService = ReturnType<typeof createEvidencePostgresService>;
export type {
  EvidenceActivityInput,
  EvidenceAuditInput,
  EvidenceLinkInput,
  EvidenceListQuery,
  EvidenceRecordInput,
};
