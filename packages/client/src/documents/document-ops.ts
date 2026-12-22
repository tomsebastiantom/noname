import { type DocumentOpDto, type DocumentOpsDto, documentOpRouteTable } from "@noname/contracts";
import { apiFetchDataParsed } from "../lib/api";
import { clientOpHeaders } from "../lib/client-op";
import { buildPageUrl } from "../lib/pagination";

export type DocumentOpRow = DocumentOpDto;

export type DocumentOpsResponse = DocumentOpsDto;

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
