import { REDIRECT_DOCUMENT_TYPE, REDIRECT_MAP_KEY, validateRedirectMap } from "@noname/documents";
import { RedirectEvents } from "../events";

/**
 * The write rule set for a **platform** document type: the types the documents table discriminates by `type` and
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
   * The row key the type is a singleton on. A site has one map, like one `page_tree` `main`: a second row would make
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
 * Names a tenant content type may not take.
 *
 * A tenant-created content type named `redirect` would shadow the platform type and silently make every map write
 * land in a field-schema the platform never reads. Refusing the name at creation is the one place that collision can
 * be prevented; the alternative is a write path that forks on which registry happens to answer first.
 */
export const RESERVED_CONTENT_TYPE_NAMES: readonly string[] = Object.freeze([
  REDIRECT_DOCUMENT_TYPE,
]);
