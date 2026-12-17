import type {
  ContentTypeDocumentService,
  ContentTypeRegistry,
  ContentTypeCursorPosition,
} from "../../../kernel/documents/ports";
import {
  type CursorCodec,
  cursorCodecFromEnv,
  InvalidCursorError,
  pageCursorFingerprint,
  pageFromRows,
} from "../../../kernel/http/pagination";
import { CONTENT_TYPES_CURSOR_KIND } from "../../../kernel/documents/ports";

/** ContentTypeStores (SRV-CX-02 increment 5). */
type ContentTypeStores = ContentTypeRegistry;

import { ConflictError, NotFoundError } from "../../../kernel/errors/domain-error";
import { ContentTypeEvents } from "../events";
import { publishDocumentEvent } from "../publish-document-event";
import { validateContentTypeName, validateSchema } from "./content-type-validation";

const CONTENT_TYPES_SORT = "name:asc,id:asc";

/** Canonical cursor binding: the tenant scope and the one supported order. */
export function contentTypeListFingerprint(orgId: string): string {
  return pageCursorFingerprint({ filters: { orgId }, sort: CONTENT_TYPES_SORT });
}

/** The authenticated payload is decrypted; this collection validates `[name, id]`. */
export function assertContentTypeCursorPosition(
  raw: readonly unknown[],
): ContentTypeCursorPosition {
  if (
    raw.length !== 2 ||
    typeof raw[0] !== "string" ||
    raw[0].length === 0 ||
    raw[0].length > 512 ||
    typeof raw[1] !== "string" ||
    raw[1].length === 0 ||
    raw[1].length > 128
  ) {
    throw new InvalidCursorError("malformed");
  }
  return [raw[0], raw[1]] as const;
}

export function createContentTypesService(
  storage: ContentTypeStores,
  options: { cursorCodec?: CursorCodec } = {},
): ContentTypeDocumentService {
  let processCodec: CursorCodec | null = options.cursorCodec ?? null;
  const resolveCodec = (): CursorCodec => {
    if (!processCodec) processCodec = cursorCodecFromEnv();
    return processCodec;
  };
  const lazyCodec: CursorCodec = {
    encode: (input) => resolveCodec().encode(input),
    decode: (token, binding) => resolveCodec().decode(token, binding),
  };
  return {
    codec: resolveCodec,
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
    async list(orgId, page) {
      const rows = await storage.findContentTypes(orgId, page);
      return pageFromRows(
        rows,
        page.limit,
        (row) => [row.name, row.id] as const,
        {
          codec: lazyCodec,
          kind: CONTENT_TYPES_CURSOR_KIND,
          fingerprint: contentTypeListFingerprint(orgId),
        },
      );
    },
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
