import { randomUUID } from "node:crypto";
import type {
  CreateDocumentInput,
  DocumentDTO,
  DocumentFilters,
  DocumentStorage,
  DocumentType,
} from "../../kernel/documents/ports";
import type { FormListPageRequest, FormListStore } from "./ports";

function cursorLiteral(date: Date): string {
  return `${date.toISOString().slice(0, 23)}000`;
}

/**
 * Purpose-built in-memory DocumentStorage for the forms domain tests.
 *
 * The documents package has a richer fake tailored to content types; forms only need document rows, so this keeps
 * the test about form lifecycle (draft / publish / snapshot / resolve) instead of storage internals.
 */
export function memoryStorage(): DocumentStorage & FormListStore & { rows: DocumentDTO[] } {
  const rows: DocumentDTO[] = [];

  const matches = (row: DocumentDTO, filters?: DocumentFilters): boolean => {
    if (!filters) return true;
    if (filters.type && row.type !== filters.type) return false;
    if (filters.status && row.status !== filters.status) return false;
    return true;
  };

  const storage = {
    rows,
    async createDocument(input: CreateDocumentInput): Promise<DocumentDTO> {
      const segment = input.segment ?? "default";
      const clash = rows.find(
        (row) =>
          row.orgId === input.orgId &&
          row.type === input.type &&
          row.key === input.key &&
          row.segment === segment,
      );
      if (clash) throw new Error(`duplicate document ${input.type}/${input.key}/${segment}`);
      const row: DocumentDTO = {
        id: randomUUID(),
        orgId: input.orgId,
        type: input.type as DocumentType,
        key: input.key,
        schemaVersion: 1,
        version:
          rows.filter(
            (r) => r.orgId === input.orgId && r.type === input.type && r.key === input.key,
          ).length + 1,
        segment,
        environment: input.environment ?? "live",
        snapshotId: null,
        status: input.status ?? "draft",
        baseVersion: input.baseVersion ?? null,
        data: input.data,
        meta: input.meta ?? {},
        collectionId: input.collectionId ?? null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      rows.push(row);
      return row;
    },
    async listDocuments(orgId: string, filters?: DocumentFilters): Promise<DocumentDTO[]> {
      return rows.filter((row) => row.orgId === orgId && matches(row, filters));
    },
    async listFormRows(orgId: string, page: FormListPageRequest) {
      const ordered = rows
        .filter((row) => row.orgId === orgId && row.type === "form" && row.status !== "archived")
        .map((row) => ({ row, cursorUpdatedAt: cursorLiteral(row.updatedAt) }))
        .sort(
          (a, b) =>
            b.cursorUpdatedAt.localeCompare(a.cursorUpdatedAt) || b.row.id.localeCompare(a.row.id),
        )
        .filter((entry) =>
          page.position === null
            ? true
            : entry.cursorUpdatedAt < page.position[0] ||
              (entry.cursorUpdatedAt === page.position[0] && entry.row.id < page.position[1]),
        );
      return ordered.slice(0, page.limit + 1).map(({ row, cursorUpdatedAt }) => ({
        ...row,
        cursorUpdatedAt,
      }));
    },
    async countDocuments(orgId: string, filters?: DocumentFilters): Promise<number> {
      return rows.filter((row) => row.orgId === orgId && matches(row, filters)).length;
    },
    async findDocument(
      orgId: string,
      type: string,
      key: string,
      segment = "default",
      environment: "live" | "preview" = "live",
    ): Promise<DocumentDTO | null> {
      return (
        rows.find(
          (row) =>
            row.orgId === orgId &&
            row.type === type &&
            row.key === key &&
            row.segment === segment &&
            row.environment === environment,
        ) ?? null
      );
    },
    async findDocumentById(orgId: string, id: string): Promise<DocumentDTO | null> {
      return rows.find((row) => row.orgId === orgId && row.id === id) ?? null;
    },
    async findSnapshotDocument(): Promise<DocumentDTO | null> {
      return null;
    },
    async updateDocument(
      orgId: string,
      id: string,
      data: Record<string, unknown>,
    ): Promise<DocumentDTO> {
      const row = rows.find((r) => r.orgId === orgId && r.id === id);
      if (!row) throw new Error("not found");
      row.data = data;
      row.updatedAt = new Date();
      return row;
    },
    async publishDocument(orgId: string, id: string): Promise<DocumentDTO> {
      const row = rows.find((r) => r.orgId === orgId && r.id === id);
      if (!row) throw new Error("not found");
      for (const sibling of rows) {
        if (
          sibling.orgId === row.orgId &&
          sibling.type === row.type &&
          sibling.key === row.key &&
          sibling.segment === row.segment &&
          sibling.id !== row.id &&
          sibling.status === "published"
        ) {
          sibling.status = "archived";
        }
      }
      row.status = "published";
      row.updatedAt = new Date();
      return row;
    },
    async archiveDocument(orgId: string, id: string): Promise<DocumentDTO> {
      const row = rows.find((r) => r.orgId === orgId && r.id === id);
      if (!row) throw new Error("not found");
      row.status = "archived";
      return row;
    },
    async deleteDocument(orgId: string, id: string): Promise<void> {
      const index = rows.findIndex((r) => r.orgId === orgId && r.id === id);
      if (index >= 0) rows.splice(index, 1);
    },
  };

  return storage as unknown as DocumentStorage & FormListStore & { rows: DocumentDTO[] };
}
