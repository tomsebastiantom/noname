import { randomUUID } from "node:crypto";
import type {
  DocumentDTO,
  DocumentOpDTO,
  DocumentVersionListRow,
} from "../../kernel/documents/ports";
import type { PlatformAdminStore } from "./ports";

/** Format the wall-clock `updated_at` literal the platform-admin list cursor stores (6 fractional digits, no Z). */
export function listCursorTimestamp(date: Date): string {
  return date.toISOString().replace(/\.(\d{3})Z$/, ".$1000");
}

/** Format the UTC `published_at` literal the version cursor stores. */
export function versionCursorTimestamp(date: Date): string {
  return date.toISOString().replace(/\.(\d{3})Z$/, ".$1000Z");
}

function compareDesc(a: string, b: string): number {
  return a < b ? 1 : a > b ? -1 : 0;
}

function parseListCursor(literal: string): number {
  return Date.parse(`${literal}Z`);
}

function parseVersionCursor(literal: string): number {
  return Date.parse(literal);
}

/**
 * In-memory implementation of the platform-admin storage port.
 *
 * It mirrors the PostgreSQL adapter's documented semantics so service tests exercise the same
 * optimistic revision, draft/publish/archive, history and audit behaviour without a database. The
 * physical adapter has its own DB-gated integration test; this is not a production store.
 */
export function createMemoryPlatformAdminStore() {
  const rows: DocumentDTO[] = [];
  const versions: Array<{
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
  }> = [];
  const ops: DocumentOpDTO[] = [];
  let tick = 0;

  const now = (): Date => new Date(Date.now() + tick++);

  function publishSnapshot(row: DocumentDTO, revision: number, publishedBy?: string | null) {
    versions.push({
      id: randomUUID(),
      orgId: row.orgId,
      documentId: row.id,
      type: row.type,
      key: row.key,
      segment: row.segment,
      environment: row.environment,
      version: revision,
      data: structuredClone(row.data),
      meta: structuredClone(row.meta),
      publishedAt: now(),
      publishedBy: publishedBy ?? null,
    });
  }

  const store: PlatformAdminStore = {
    async listPlatformAdminRows(orgId, type, filters, page) {
      const term = filters.q?.trim().toLowerCase();
      let candidates = rows.filter((row) => row.orgId === orgId && row.type === type);
      if (filters.status) candidates = candidates.filter((row) => row.status === filters.status);
      if (filters.surface && type === "admin_route") {
        candidates = candidates.filter((row) => row.data.surface === filters.surface);
      }
      if (term) {
        candidates = candidates.filter((row) => {
          const haystack = [row.data.title, row.data.path, row.data.section, row.data.description]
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

    async listPlatformAdminRoutesByPath(orgId, path) {
      return rows
        .filter(
          (row) =>
            row.orgId === orgId &&
            row.type === "admin_route" &&
            row.status !== "archived" &&
            row.data.path === path,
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

    async createPlatformAdminDraft(input) {
      const at = now();
      const row: DocumentDTO = {
        id: randomUUID(),
        orgId: input.orgId,
        type: input.type,
        key: randomUUID(),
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
      const keepPublished = input.keepPublished === true && row.status === "published";
      row.data = structuredClone(input.data);
      row.revision = input.expectedRevision + 1;
      row.status = keepPublished ? "published" : row.status === "published" ? "draft" : row.status;
      row.updatedAt = now();
      if (keepPublished) publishSnapshot(row, input.expectedRevision + 1, input.publishedBy);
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
      publishSnapshot(row, input.expectedRevision + 1, input.publishedBy);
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
      return structuredClone(row);
    },

    async listPlatformAdminVersions(orgId, documentId, page) {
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
      return candidates.slice(0, page.limit + 1).map(
        (version): DocumentVersionListRow => ({
          ...structuredClone(version),
          cursorPublishedAt: versionCursorTimestamp(version.publishedAt),
        }),
      );
    },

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

    async recordDocumentOp(input) {
      const documentId = input.documentId;
      const previous = ops
        .filter(
          (op) => op.orgId === input.orgId && op.documentId === documentId,
        )
        .reduce((max, op) => Math.max(max, op.serverVersion), 0);
      const serverVersion = previous + 1;
      ops.push({
        id: randomUUID(),
        orgId: input.orgId,
        documentId,
        serverVersion,
        operation: input.operation,
        actorType: input.audit.actorType,
        actorId: input.audit.actorId,
        onBehalfOf: input.audit.onBehalfOf ?? null,
        taskId: input.audit.taskId ?? null,
        clientId: input.clientId ?? null,
        clientSeq: input.clientSeq ?? null,
        payload: (input.payload ?? null) as DocumentOpDTO["payload"],
        createdAt: now(),
      });
      return { serverVersion };
    },
  };

  return { store, rows, versions, ops };
}
