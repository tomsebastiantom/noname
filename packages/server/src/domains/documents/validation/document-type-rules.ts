import { REDIRECT_DOCUMENT_TYPE, REDIRECT_MAP_KEY, validateRedirectMap } from "@noname/documents";
import { RedirectEvents } from "../events";

/**
 * The write rule set for a **platform-owned singleton** document type: the types the documents table discriminates by `type` and
 * the platform owns, as opposed to the tenant's own content types.
 *
 * Why this registry exists (F4 D7 / L44): a `redirect` document cannot be a tenant content type. Content types are
 * rows an operator creates per tenant (`POST /api/documents/content-types`), so a tenant that never ran a seed would
 * have no `redirect` type and every write — a human's or an agent's — would answer `NotFound`. The type is therefore
 * platform-owned, and its rule set has to live where the **content-write pipeline already validates**: one registry,
 * consulted by `prepareContentWrite`, used by every caller of the content service.
 *
 * That is the property the brief asks for: an agent draft and a human write reach the same validation, because both
 * reach the same pipeline. A second validator in the agent applier would be a second answer to "would this apply?".
 */
export interface DocumentTypeRule {
  /**
   * The row key the type is a singleton on. A site has one map: a second row would make
   * "which rule wins" a question about row order instead of about the map.
   */
  key: string;
  /** This type's own event names; each document type announces in its own namespace. */
  events: { created: string; updated: string };
  /**
   * Validate the whole `data` object and answer what is stored. There is no field schema for a platform type, so
   * this is the only place the shape is decided.
   */
  validate(data: unknown): { valid: boolean; errors?: string[]; data?: Record<string, unknown> };
}

const REDIRECT_RULE: DocumentTypeRule = {
  key: REDIRECT_MAP_KEY,
  events: { created: RedirectEvents.CREATED, updated: RedirectEvents.UPDATED },
  validate(data) {
    const verdict = validateRedirectMap(data);
    if (!verdict.valid || !verdict.map) {
      return { valid: false, errors: verdict.errors ?? ["invalid redirect map"] };
    }
    // The normalised map is what is stored: the write path and the edge then share one spelling of every path.
    return { valid: true, data: { rules: verdict.map.rules } };
  },
};

export const DOCUMENT_TYPE_RULES: Readonly<Record<string, DocumentTypeRule>> = Object.freeze({
  [REDIRECT_DOCUMENT_TYPE]: REDIRECT_RULE,
});

/** The rule set for a platform type, or `undefined` when the type is a tenant content type (or unknown). */
export function documentTypeRuleFor(type: string): DocumentTypeRule | undefined {
  return Object.hasOwn(DOCUMENT_TYPE_RULES, type) ? DOCUMENT_TYPE_RULES[type] : undefined;
}

/**
 * Platform-owned document kinds that are **not** tenant-registrable schema content types.
 *
 * These are the one namespace guard for `POST/PUT /api/documents/content-types`. Authored content type `page` is
 * deliberately NOT in this list: it is a tenant content type and may never be confused with routing again.
 * `route` and `layout` are platform kinds, so a tenant content type can never take either name. The retired
 * `page_tree` kind stays reserved so a tenant type can never revive the old routing namespace.
 */
export const RESERVED_CONTENT_TYPE_NAMES: readonly string[] = Object.freeze([
  "content",
  "content_type",
  "route",
  "page_tree",
  "tenant_settings",
  "asset",
  "layout",
  "backend-logic",
  "form",
  "form_version",
  // Platform admin registry (RFC 2026-12-17): written only by the platform-admin domain and API.
  "admin_panel",
  "admin_route",
  REDIRECT_DOCUMENT_TYPE,
]);

/**
 * The reserved platform-admin document family. These rows live in the platform org and are
 * reachable only through the platform-admin service; the generic tenant content API must not
 * read, rewrite, publish or delete them even in the platform org with a content permission.
 */
export const ADMIN_REGISTRY_DOCUMENT_TYPES: readonly string[] = Object.freeze([
  "admin_panel",
  "admin_route",
]);

export function isAdminRegistryDocumentType(type: string): boolean {
  return ADMIN_REGISTRY_DOCUMENT_TYPES.includes(type);
}

/**
 * Every platform-owned document type (`documents.type`).
 *
 * This is the platform's closed vocabulary, not the content-type reservation list. `auth_provider` and
 * `notification_email` are platform-seeded **schema content types**: they are registered through the ordinary
 * content-type API, validated by their schema and field rules, and read by their specialised runtime. They must
 * therefore remain registrable and visible in the Content entries read model; only the kinds above are forbidden
 * names. A tenant-created content type named `route`, `layout` or `redirect` would shadow a platform kind and
 * silently make every write land in a field-schema the platform never reads.
 */
export const PLATFORM_DOCUMENT_TYPES: readonly string[] = Object.freeze([
  ...RESERVED_CONTENT_TYPE_NAMES,
  "auth_provider",
  "notification_email",
]);
