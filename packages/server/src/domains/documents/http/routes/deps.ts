import type { AuthorizationPort } from "../../../auth/ports";
import type { DocumentService, DocumentStorage } from "../../ports";

export interface DocumentsRouteDeps {
  service: DocumentService;
  storage: DocumentStorage;
  authorization: AuthorizationPort;
}
