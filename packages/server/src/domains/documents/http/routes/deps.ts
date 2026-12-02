import type { AuthorizationPort } from "../../../../kernel/auth/ports";
import type { DocumentService, DocumentStorage } from "../../../../kernel/documents/ports";

export interface DocumentsRouteDeps {
  service: DocumentService;
  storage: DocumentStorage;
  authorization: AuthorizationPort;
}
