import { randomUUID } from "node:crypto";
import type {
  DocumentDTO,
  DocumentOpDTO,
  DocumentVersionListRow,
} from "../../kernel/documents/ports";
import { ConflictError } from "../../kernel/errors/domain-error";
import type {
  PlatformAdminSnapshotRecord,
  PlatformAdminStore,
  PlatformAdminWriteAudit,
  PlatformAdminWriteTx,
} from "./ports";

/** Format the wall-clock `updated_at` literal the platform-admin list cursor stores (6 fractional digits, no Z). */
export function listCursorTimestamp(date: Date): string {
  return date.toISOString().replace(/\.(\d{3})Z$/, ".$1000");
}

/** Format the UTC `published_at` literal the version cursor stores. */
export function versionCursorTimestamp(date: Date): string {
  return date.toISOString().replace(/\.(\d{3})Z$/, ".$1000Z");
}

function parseListCursor(literal: string): number {
  return Date.parse(`${literal}Z`);
}

function parseVersionCursor(literal: string): number {
  return Date.parse(literal);
}

type StoredVersion = {
  id: string;
  orgId: string;
  documentId: string;
  type: string;
  key: string;
  segment: string;
  environment: string;
  version: number;
  data: Record<string, unknown>;
  meta: Record<string, unknown>;
  publishedAt: Date;
  publishedBy: string | null;
};

/**
 * In-memory implementation of the platform-admin storage port.
 *
 * It mirrors the PostgreSQL adapter's transaction semantics: mutations run one at a time under a
 * per-store mutex (the in-process stand-in for the org/registry advisory lock), failed work rolls
 * back the rows, snapshots and audit entries together, and outer reads wait for the current commit.
 * The physical adapter has its own DB-gated integration and concurrency tests; this is not a
 * production store.
 */
export function createMemoryPlatformAdminStore() {
  const rows: DocumentDTO[] = [];
  const versions: StoredVersion[] = [];
  const ops: DocumentOpDTO[] = [];
  let tick = 0;
  let tail: Promise<void> = Promise.resolve();

  const now = (): Date => new Date(Date.now() + tick++);

  function recordOp(documentId: string, orgId: string, audit: PlatformAdminWriteAudit): void {
    const previous = ops
      .filter((op) => op.orgId === orgId && op.documentId === documentId)
      .reduce((max, op) => Math.max(max, op.serverVersion), 0);
    ops.push({
      id: randomUUID(),
      orgId,
      documentId,
      serverVersion: previous + 1,
      operation: audit.operation,
      actorType: audit.audit.actorType,
      actorId: audit.audit.actorId,
      onBehalfOf: audit.audit.onBehalfOf ?? null,
      taskId: audit.audit.taskId ?? null,
      clientId: null,
      clientSeq: null,
      payload: audit.payload as DocumentOpDTO["payload"],
      documentRevision: null,
      sourceRevision: null,
      changes: [],
      createdAt: now(),
    });
  }

  function latestSnapshots(
    orgId: string,
    type: string,
    documentId?: string,
  ): PlatformAdminSnapshotRecord[] {
    const candidates = versions
      .filter(
        (version) =>
          version.orgId === orgId &&
          version.type === type &&
          (!documentId || version.documentId === documentId),
      )
      .sort(
        (a, b) =>
          // Revision is the monotonic publication order; wall-clock publication time and row id
          // are only deterministic tie-breakers (equal milliseconds / backward clocks must not
          // select an older snapshot).
          b.version - a.version ||
          b.publishedAt.getTime() - a.publishedAt.getTime() ||
          (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
      );
    const seen = new Set<string>();
    const latest: PlatformAdminSnapshotRecord[] = [];
    for (const version of candidates) {
      if (seen.has(version.documentId)) continue;
      seen.add(version.documentId);
      latest.push({
        documentId: version.documentId,
        revision: version.version,
        data: structuredClone(version.data),
        publishedAt: version.publishedAt,
        publishedBy: version.publishedBy,
      });
    }
    return latest;
  }

  const tx: PlatformAdminWriteTx = {
    async findDocumentById(orgId, id) {
      const row = rows.find((candidate) => candidate.id === id && candidate.orgId === orgId);
      return row ? structuredClone(row) : null;
    },

    async findDocumentsByIds(orgId, ids) {
      const wanted = new Set(ids);
      return rows
        .filter((row) => row.orgId === orgId && wanted.has(row.id))
        .map((row) => structuredClone(row));
    },

    async listOpenPlatformAdminRoutes(orgId) {
      return rows
        .filter(
          (row) => row.orgId === orgId && row.type === "admin_route" && row.status !== "archived",
        )
        .map((row) => structuredClone(row));
    },

    async listPublishedPlatformAdminRows(orgId, type) {
      return rows
        .filter(
          (row) =>
            row.orgId === orgId &&
            row.type === type &&
            row.status === "published" &&
            row.environment === "live",
        )
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
        .map((row) => structuredClone(row));
    },

    async getLatestPlatformAdminSnapshot(orgId, documentId, type) {
      return latestSnapshots(orgId, type, documentId)[0] ?? null;
    },

    async listLatestPlatformAdminSnapshots(orgId, type) {
      return latestSnapshots(orgId, type);
    },

    async insertPlatformAdminDraft(input) {
      const at = now();
      const id = input.id ?? randomUUID();
      if (rows.some((candidate) => candidate.id === id)) {
        throw new ConflictError(`Platform admin seed id '${id}' is already in use`, {
          reason: "duplicate_id",
          id,
        });
      }
      const key = input.key ?? randomUUID();
      if (
        rows.some(
          (candidate) =>
            candidate.orgId === input.orgId &&
            candidate.type === input.type &&
            candidate.key === key,
        )
      ) {
        throw new ConflictError(`Platform admin seed key '${key}' is already in use`, {
          reason: "duplicate_key",
          key,
        });
      }
      const row: DocumentDTO = {
        id,
        orgId: input.orgId,
        type: input.type,
        key,
        version: 1,
        revision: 1,
        schemaVersion: 1,
        segment: "default",
        environment: "live",
        snapshotId: null,
        status: "draft",
        baseVersion: null,
        data: structuredClone(input.data),
        meta: {},
        collectionId: null,
        createdAt: at,
        updatedAt: at,
      };
      rows.push(row);
      recordOp(row.id, input.orgId, input.audit);
      return structuredClone(row);
    },

    async savePlatformAdminDraft(input) {
      const row = rows.find(
        (candidate) =>
          candidate.id === input.id &&
          candidate.orgId === input.orgId &&
          candidate.type === input.type,
      );
      if (!row || row.status === "archived") return null;
      if ((row.revision ?? 1) !== input.expectedRevision) return null;
      row.data = structuredClone(input.data);
      row.revision = input.expectedRevision + 1;
      row.updatedAt = now();
      recordOp(row.id, input.orgId, input.audit);
      return structuredClone(row);
    },

    async publishPlatformAdminDocument(input) {
      const row = rows.find(
        (candidate) =>
          candidate.id === input.id &&
          candidate.orgId === input.orgId &&
          candidate.type === input.type,
      );
      if (!row || row.status === "archived") return null;
      if ((row.revision ?? 1) !== input.expectedRevision) return null;
      row.revision = input.expectedRevision + 1;
      row.status = "published";
      row.updatedAt = now();
      const publishedAt = now();
      versions.push({
        id: randomUUID(),
        orgId: row.orgId,
        documentId: row.id,
        type: row.type,
        key: row.key,
        segment: row.segment,
        environment: row.environment,
        version: row.revision,
        data: structuredClone(row.data),
        meta: structuredClone(row.meta),
        publishedAt,
        publishedBy: input.publishedBy ?? null,
      });
      recordOp(row.id, input.orgId, input.audit);
      return structuredClone(row);
    },

    async archivePlatformAdminDocument(input) {
      const row = rows.find(
        (candidate) =>
          candidate.id === input.id &&
          candidate.orgId === input.orgId &&
          candidate.type === input.type,
      );
      if (!row || row.status === "archived") return null;
      if ((row.revision ?? 1) !== input.expectedRevision) return null;
      row.revision = input.expectedRevision + 1;
      row.status = "archived";
      row.updatedAt = now();
      recordOp(row.id, input.orgId, input.audit);
      return structuredClone(row);
    },
  };

  const store: PlatformAdminStore = {
    async listPlatformAdminRows(orgId, type, filters, page) {
      await tail;
      const term = filters.q?.trim().toLowerCase();
      let candidates = rows.filter((row) => row.orgId === orgId && row.type === type);
      if (filters.status) candidates = candidates.filter((row) => row.status === filters.status);
      if (filters.surface && type === "admin_route") {
        candidates = candidates.filter((row) => row.data.surface === filters.surface);
      }
      if (term) {
        candidates = candidates.filter((row) => {
          const haystack = [row.data.title, row.data.path, row.data.description]
            .filter((value): value is string => typeof value === "string")
            .join("\n")
            .toLowerCase();
          return haystack.includes(term);
        });
      }
      candidates.sort(
        (a, b) => b.updatedAt.getTime() - a.updatedAt.getTime() || (a.id < b.id ? 1 : -1),
      );
      if (page.position) {
        const threshold = parseListCursor(page.position[0]);
        candidates = candidates.filter(
          (row) =>
            row.updatedAt.getTime() < threshold ||
            (row.updatedAt.getTime() === threshold && row.id < page.position![1]),
        );
      }
      return candidates.slice(0, page.limit + 1).map((row) => ({
        ...structuredClone(row),
        cursorUpdatedAt: listCursorTimestamp(row.updatedAt),
      }));
    },

    async listPlatformAdminVersions(orgId, documentId, page) {
      await tail;
      let candidates = versions
        .filter((version) => version.orgId === orgId && version.documentId === documentId)
        .sort(
          (a, b) =>
            b.publishedAt.getTime() - a.publishedAt.getTime() ||
            (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
        );
      if (page.position) {
        const threshold = parseVersionCursor(page.position[0]);
        candidates = candidates.filter(
          (version) =>
            version.publishedAt.getTime() < threshold ||
            (version.publishedAt.getTime() === threshold && version.id < page.position![1]),
        );
      }
      return candidates.slice(0, page.limit + 1).map((version): DocumentVersionListRow => ({
        ...structuredClone(version),
        cursorPublishedAt: versionCursorTimestamp(version.publishedAt),
      }));
    },

    async findDocumentById(orgId, id) {
      await tail;
      const row = rows.find((candidate) => candidate.id === id && candidate.orgId === orgId);
      return row ? structuredClone(row) : null;
    },

    async findDocumentsByIds(orgId, ids) {
      await tail;
      const wanted = new Set(ids);
      return rows
        .filter((row) => row.orgId === orgId && wanted.has(row.id))
        .map((row) => structuredClone(row));
    },

    async listOpenPlatformAdminRoutes(orgId) {
      await tail;
      return rows
        .filter(
          (row) => row.orgId === orgId && row.type === "admin_route" && row.status !== "archived",
        )
        .map((row) => structuredClone(row));
    },

    async listPublishedPlatformAdminRows(orgId, type) {
      await tail;
      return rows
        .filter(
          (row) =>
            row.orgId === orgId &&
            row.type === type &&
            row.status === "published" &&
            row.environment === "live",
        )
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
        .map((row) => structuredClone(row));
    },

    async getLatestPlatformAdminSnapshot(orgId, documentId, type) {
      await tail;
      return latestSnapshots(orgId, type, documentId)[0] ?? null;
    },

    async listLatestPlatformAdminSnapshots(orgId, type) {
      await tail;
      return latestSnapshots(orgId, type);
    },

    async withPlatformAdminTransaction(_orgId, work) {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const prior = tail;
      tail = prior.then(() => gate);
      await prior;
      const backup = {
        rows: structuredClone(rows),
        versions: structuredClone(versions),
        ops: structuredClone(ops),
      };
      try {
        return await work(tx);
      } catch (error) {
        rows.splice(0, rows.length, ...backup.rows);
        versions.splice(0, versions.length, ...backup.versions);
        ops.splice(0, ops.length, ...backup.ops);
        throw error;
      } finally {
        release();
      }
    },
  };

  return { store, rows, versions, ops };
}
