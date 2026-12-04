import type { AuthorizationPort } from "../../kernel/auth/ports";
import type { ContentValidator, DocumentStorage } from "../../kernel/documents/ports";
import type { AssetBinaryStorage } from "./assets/binary";
import {
  AUTH_PROVIDER_CONTENT_TYPE,
  type AuthProviderSecretWriter,
  extractAuthProviderSecrets,
} from "./content-types/auth-provider";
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
  /**
   * The secret store, when the deployment has one (SRV-ID-04): the domain uses it to move an auth-provider document's client secret out of `data` and leave a `secretRef`.
   * Optional because a deployment without the store still serves reads; the write path then leaves the inline field for the fallback branch to read.
   */
  secretStore?: AuthProviderSecretWriter;
}

export function createDocumentsDomain(deps: DocumentsDomainDeps) {
  const storage = deps.storage;
  const service = createDocumentsService(storage, deps.validator ?? contentValidator, {
    onContentPublished: deps.onContentPublished,
    // The asset port mints every asset URL; the service must hold the same instance the routes use (`EXT-02`).
    assetBinary: deps.assetBinary,
    // One hook for every content write; only the auth-provider type moves anything (SRV-ID-04).
    beforePersist: deps.secretStore
      ? async (orgId: string, type: string, data: Record<string, unknown>, actorId: string) =>
          type === AUTH_PROVIDER_CONTENT_TYPE
            ? (await extractAuthProviderSecrets(orgId, data, deps.secretStore!, actorId)).data
            : data
      : undefined,
  });
  const routes = createDocumentsRoutes(service, storage, deps.assetBinary, deps.authorization);
  return { storage, service, routes };
}
