import {
  type DocumentOpDto,
  type DocumentOpsDto,
  type DocumentRecordDto,
  documentOpRouteTable,
  type ResourceLifecycle,
  type ResourceOwner,
} from "@noname/contracts";
import { apiFetchDataParsed } from "../lib/api";
import { clientOpHeaders } from "../lib/client-op";
import { buildPageUrl } from "../lib/pagination";

export type DocumentOpRow = DocumentOpDto;

export async function listDocumentOps(
  documentId: string,
  opts?: {
    fromVersion?: number;
    from?: string;
    to?: string;
    actor?: string;
    action?: string;
    changedField?: string;
    order?: "asc" | "desc";
    limit?: number;
    cursor?: string | null;
  },
): Promise<DocumentOpsDto> {
  const path = buildPageUrl(
    documentOpRouteTable.documentOps.path.replace(":id", encodeURIComponent(documentId)),
    { limit: opts?.limit, cursor: opts?.cursor },
    {
      from_version: opts?.fromVersion,
      from: opts?.from,
      to: opts?.to,
      actor: opts?.actor,
      action: opts?.action,
      changedField: opts?.changedField,
      order: opts?.order,
    },
  );
  return apiFetchDataParsed(path, documentOpRouteTable.documentOps.response);
}

function documentTrustPath(route: { path: string }, documentId: string): string {
  return route.path.replace(":id", encodeURIComponent(documentId));
}

export async function getDocumentLifecycle(documentId: string): Promise<ResourceLifecycle> {
  return apiFetchDataParsed(
    documentTrustPath(documentOpRouteTable.documentLifecycle, documentId),
    documentOpRouteTable.documentLifecycle.response,
  );
}

/** Omitting owner assigns the signed-in user; null clears the owner. */
export async function setDocumentOwner(
  documentId: string,
  owner?: ResourceOwner | null,
): Promise<ResourceLifecycle> {
  return apiFetchDataParsed(
    documentTrustPath(documentOpRouteTable.documentOwner, documentId),
    documentOpRouteTable.documentOwner.response,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(owner === undefined ? {} : { owner }),
    },
  );
}

/** Archive -> draft only; republishing is a separate explicit operation. */
export async function unarchiveDocument(documentId: string): Promise<DocumentRecordDto> {
  return apiFetchDataParsed(
    documentTrustPath(documentOpRouteTable.documentUnarchive, documentId),
    documentOpRouteTable.documentUnarchive.response,
    { method: "POST" },
  );
}

export { clientOpHeaders };
