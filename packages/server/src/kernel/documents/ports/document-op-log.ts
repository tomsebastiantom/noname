import type { WriteAudit } from "@noname/auth";
import type { DocumentOpEvent } from "../document-op-payload";
import type { DocumentOpDTO } from "./common";

/** One history write that joins the document mutation's own transaction. */
export interface DocumentOpWrite {
  operation: string;
  audit: WriteAudit;
  payload?: DocumentOpEvent;
  clientId?: string;
  clientSeq?: number;
}

/**
 * The append-only edit log (`document_ops`).
 *
 * Every operation on every document type is appended here, and the log is the concurrency
 * backbone: `recordDocumentOp` allocates the next `server_version` for a document and dedups a
 * client retry, while `listDocumentOps` replays it. Writing the log is not writing a document, so
 * it is its own aggregate rather than part of `DocumentRowStore`.
 */
export interface DocumentOpLog {
  recordDocumentOp(input: {
    orgId: string;
    documentId: string;
    operation: string;
    audit: WriteAudit;
    /** The op payload the domain builds; the adapter stores it verbatim. */
    payload?: DocumentOpEvent;
    clientId?: string;
    clientSeq?: number;
  }): Promise<{ serverVersion: number } | null>;
  listDocumentOps(input: {
    orgId: string;
    documentId: string;
    fromVersion?: number;
    /** Exclusive keyset position on the ascending `server_version` order. */
    cursorVersion?: number;
    from?: Date;
    to?: Date;
    actor?: string;
    action?: string;
    changedField?: string;
    /** Ascending is the replay order; descending is the history read. */
    order?: "asc" | "desc";
    limit?: number;
  }): Promise<DocumentOpDTO[]>;
}
