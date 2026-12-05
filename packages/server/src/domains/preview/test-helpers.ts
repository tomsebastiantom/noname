import type { CreateDocumentInput } from "../../kernel/documents/ports";
import type { DocumentDTO } from "../../kernel/documents/ports/common";
import type { ContentSnapshotDTO } from "../../kernel/documents/ports/content";
import type { PreviewShareStore } from "./shares";

/**
 * An in-memory `documents` row store + changeset table for the preview domain's tests.
 *
 * The preview share is a document row (see `shares.ts` for why), so the whole feature — creation, lookup,
 * approval, revocation — is exercised against the port it actually uses instead of a mock with expectations.
 * One `rows` array, like the real table: a test seeds the preview rows a snapshot fingerprint reads and the
 * share rows the service writes into the same collection, which is what catches a query that forgets its
 * `type` or `environment` filter.
 *
 * It is a test helper, not a fake production path: nothing here is exported from the domain's index. The
 * `test-helpers.ts` name is also load-bearing — the error-taxonomy ratchet excludes fixtures from the
 * "raw throw" count (`platform/error-taxonomy.test.ts`), because a fixture's "not implemented" is not the
 * finding that ratchet tracks.
 */
export type MemoryDocumentStore = PreviewShareStore & {
  rows: DocumentDTO[];
  snapshots: ContentSnapshotDTO[];
};

export function createMemoryDocumentStore(seed: DocumentDTO[] = []): MemoryDocumentStore {
  const rows: DocumentDTO[] = [...seed];
  const snapshots: ContentSnapshotDTO[] = [];
  let sequence = 0;

  return {
    rows,
    snapshots,
    async createDocument(input: CreateDocumentInput): Promise<DocumentDTO> {
      sequence += 1;
      const row: DocumentDTO = {
        id: `doc-${sequence}`,
        orgId: input.orgId,
        type: input.type,
        key: input.key,
        version: 1,
        schemaVersion: 1,
        segment: input.segment ?? "default",
        environment: input.environment ?? "live",
        snapshotId: null,
        status: input.status ?? "draft",
        baseVersion: null,
        data: input.data,
        meta: {},
        collectionId: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      rows.push(row);
      return row;
    },
    async findDocument(
      orgId: string,
      type: string,
      key: string,
      segment?: string,
    ): Promise<DocumentDTO | null> {
      return (
        rows.find(
          (row) =>
            row.orgId === orgId &&
            row.type === type &&
            row.key === key &&
            (!segment || row.segment === segment),
        ) ?? null
      );
    },
    async updateDocument(
      orgId: string,
      id: string,
      data: Record<string, unknown>,
    ): Promise<DocumentDTO> {
      const row = rows.find((candidate) => candidate.orgId === orgId && candidate.id === id);
      if (!row) throw new Error("document row not found");
      row.data = data;
      return row;
    },
    async listDocuments(
      orgId: string,
      filters: {
        type?: string;
        environment?: string;
        status?: string;
        limit?: number;
        offset?: number;
      } = {},
    ): Promise<DocumentDTO[]> {
      const matching = rows.filter(
        (row) =>
          row.orgId === orgId &&
          (!filters.type || row.type === filters.type) &&
          (!filters.environment || row.environment === filters.environment) &&
          (!filters.status || row.status === filters.status),
      );
      const offset = filters.offset ?? 0;
      const limit = filters.limit ?? 200;
      return matching.slice(offset, offset + limit);
    },
    async getSnapshot(orgId: string, id: string): Promise<ContentSnapshotDTO | null> {
      return snapshots.find((snapshot) => snapshot.orgId === orgId && snapshot.id === id) ?? null;
    },
  };
}

export function snapshotRow(overrides: Partial<ContentSnapshotDTO> = {}): ContentSnapshotDTO {
  return {
    id: "7f9ecf82-e3be-4fca-a3e7-4ccae491a530",
    orgId: "org-1",
    label: "Launch",
    state: "open",
    createdBy: "editor-1",
    createdAt: new Date("2026-12-01T00:00:00.000Z"),
    promotedAt: null,
    ...overrides,
  };
}

export function previewDocumentRow(overrides: Partial<DocumentDTO> = {}): DocumentDTO {
  return {
    id: "preview-1",
    orgId: "org-1",
    type: "layout",
    key: "home",
    version: 1,
    schemaVersion: 1,
    segment: "default",
    environment: "preview",
    snapshotId: "7f9ecf82-e3be-4fca-a3e7-4ccae491a530",
    status: "published",
    baseVersion: null,
    data: { root: "root", elements: {} },
    meta: {},
    collectionId: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}
