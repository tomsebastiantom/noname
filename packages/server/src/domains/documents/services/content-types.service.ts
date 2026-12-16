import type {
  ContentTypeDocumentService,
  ContentTypeRegistry,
} from "../../../kernel/documents/ports";

/** ContentTypeStores (SRV-CX-02 increment 5). */
type ContentTypeStores = ContentTypeRegistry;

import { ConflictError, NotFoundError } from "../../../kernel/errors/domain-error";
import { ContentTypeEvents } from "../events";
import { publishDocumentEvent } from "../publish-document-event";
import { validateContentTypeName, validateSchema } from "./content-type-validation";

export function createContentTypesService(storage: ContentTypeStores): ContentTypeDocumentService {
  return {
    async create(orgId, name, schema) {
      validateContentTypeName(name);
      validateSchema(schema);
      const existing = await storage.findContentTypeByName(orgId, name);
      if (existing) {
        throw new ConflictError(`Content type '${name}' already exists`, { name });
      }
      const created = await storage.createContentType(orgId, name, schema);
      publishDocumentEvent(ContentTypeEvents.CREATED, { orgId, name });
      return created;
    },
    list: (orgId) => storage.findContentTypes(orgId),
    get: (orgId, name) => storage.findContentTypeByName(orgId, name),
    async update(orgId, name, schema) {
      validateContentTypeName(name);
      validateSchema(schema);
      const existing = await storage.findContentTypeByName(orgId, name);
      if (!existing) throw new NotFoundError("ContentType", name);
      const updated = await storage.updateContentType(orgId, name, schema);
      publishDocumentEvent(ContentTypeEvents.UPDATED, { orgId, name });
      return updated;
    },
  };
}
