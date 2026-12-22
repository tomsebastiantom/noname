import { documentOpRouteTable } from "@noname/contracts";
import { apiFetchDataParsed } from "../lib/api";
import { clientOpHeaders } from "../lib/client-op";
import { buildPageUrl } from "../lib/pagination";

export interface DocumentOpRow {
  id: string;
  orgId: string;
  documentId: string;
  serverVersion: number;
  operation: string;
  actorType: string;
  actorId: string;
  onBehalfOf: string | null;
  taskId: string | null;
  clientId: string | null;
  clientSeq: number | null;
  payload: Record<string, unknown> | null;
  createdAt: string;
}

export interface DocumentOpsResponse {
  documentId: string;
  items: DocumentOpRow[];
  nextCursor: string | null;
}

export async function listDocumentOps(
  documentId: string,
  opts?: { fromVersion?: number; limit?: number; cursor?: string | null },
): Promise<DocumentOpsResponse> {
  const path = buildPageUrl(
    documentOpRouteTable.documentOps.path.replace(":id", encodeURIComponent(documentId)),
    { limit: opts?.limit, cursor: opts?.cursor },
    { from_version: opts?.fromVersion },
  );
  return apiFetchDataParsed(path, documentOpRouteTable.documentOps.response);
}

export { clientOpHeaders };
