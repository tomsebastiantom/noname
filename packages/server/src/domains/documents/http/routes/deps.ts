import type { DocumentService, DocumentStorage } from "../../../../kernel/documents/ports";
import type { AuthorizationPort } from "../../../auth/ports";

export interface DocumentsRouteDeps {
  service: DocumentService;
  storage: DocumentStorage;
  authorization: AuthorizationPort;
}
