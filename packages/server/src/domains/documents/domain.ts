import type { AuthorizationPort } from "../../kernel/auth/ports";
import type { ContentValidator, DocumentStorage } from "../../kernel/documents/ports";
import type { AssetBinaryStorage } from "./assets/binary";
import { createDocumentsRoutes } from "./http/api";
import { createDocumentsService } from "./service";
import { contentValidator } from "./validation/validator";

export interface DocumentsDomainDeps {
  /** Built by the composition root (`bootstrap.ts`). */
  storage: DocumentStorage;
  validator?: ContentValidator;
  /** Built by the composition root (`bootstrap.ts`). */
  assetBinary: AssetBinaryStorage;
  authorization: AuthorizationPort;
  onContentPublished?: (orgId: string, type: string, id: string) => Promise<void>;
}

export function createDocumentsDomain(deps: DocumentsDomainDeps) {
  const storage = deps.storage;
  const service = createDocumentsService(storage, deps.validator ?? contentValidator, {
    onContentPublished: deps.onContentPublished,
  });
  const routes = createDocumentsRoutes(service, storage, deps.assetBinary, deps.authorization);
  return { storage, service, routes };
}
