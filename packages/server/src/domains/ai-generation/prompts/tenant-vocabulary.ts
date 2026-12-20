import type { DocumentStorage } from "../../../kernel/documents/ports";
import { noteSwallowed } from "../../../platform/swallowed";

/**
 * The tenant names an agent needs to stay inside the tenant's real vocabulary.
 *
 * AR-C2-live: the typed prompt used to tell the model to "read the content inventory first (it
 * names the content types and the locales this tenant enables)", but `readContentInventory`
 * requires a content type and only reports entries of that type; it never enumerates types.
 * Prompted for a vocabulary its read tool could not supply, a live model invented a content type
 * (`landing-page`) and extra locale drafts. The prompt now lists the registered type names and the
 * enabled/default locales that the app already owns, before the model is asked to read anything.
 *
 * Only names and locale tags cross this seam — never a content type schema or a content body.
 * Both reads are bounded (the port is asked for at most the limit + 1 rows it documents), the
 * lists have separate character budgets so a long content-type list cannot starve locales, and the
 * rendered values are capped by count and characters and filtered to the storage vocabularies
 * (`validateContentTypeName`'s `[a-z0-9_]+`, BCP-47-shaped tags), and a failed read is recorded as
 * swallowed instead of stopping the run: an agent with no vocabulary still starts and can use its
 * read tools.
 */

export const TENANT_VOCABULARY_CONTENT_TYPE_LIMIT = 20;
export const TENANT_VOCABULARY_LOCALE_LIMIT = 20;
/** Serialized values are capped below the prompt envelope budget so one tenant cannot crowd the instructions. */
export const TENANT_VOCABULARY_CHAR_BUDGET = 1_000;
/** Per-list share of the total budget: types can never consume the locale reserve (or vice versa). */
export const TENANT_VOCABULARY_CONTENT_TYPE_CHAR_BUDGET = 750;
export const TENANT_VOCABULARY_LOCALE_CHAR_BUDGET =
  TENANT_VOCABULARY_CHAR_BUDGET - TENANT_VOCABULARY_CONTENT_TYPE_CHAR_BUDGET;

const CONTENT_TYPE_NAME = /^[a-z0-9_]{1,64}$/;
const LOCALE_TAG = /^[A-Za-z0-9-]{1,16}$/;

export interface TenantVocabulary {
  /** Registered content type names, bounded and filtered to the storage vocabulary. */
  contentTypes: string[];
  /** Enabled locale tags, bounded in the tenant's stored order. */
  locales: string[];
  /** The tenant default locale, when one is configured and valid. */
  defaultLocale: string | null;
  /**
   * True when more names/locales exist than the prompt lists. The block is then a partial list:
   * unlisted values may still exist, so a caller must not treat them as absent or invent them.
   */
  truncated: boolean;
}

export interface TenantVocabularyInput {
  contentTypes?: readonly unknown[] | null;
  locales?: readonly unknown[] | null;
  defaultLocale?: unknown;
  truncated?: boolean;
}

function takeBounded(
  values: readonly unknown[] | null | undefined,
  pattern: RegExp,
  limit: number,
  remainingChars: { value: number },
): { names: string[]; truncated: boolean } {
  const names: string[] = [];
  const seen = new Set<string>();
  if (!Array.isArray(values)) return { names, truncated: false };
  for (const raw of values) {
    if (typeof raw !== "string") continue;
    const name = raw.trim();
    if (!pattern.test(name) || seen.has(name)) continue;
    // A limit or the character budget reached with a further valid value means the list is
    // incomplete; report that honestly rather than silently dropping names.
    if (names.length >= limit || name.length + 1 > remainingChars.value) {
      return { names, truncated: true };
    }
    seen.add(name);
    names.push(name);
    remainingChars.value -= name.length + 1;
  }
  return { names, truncated: false };
}

/**
 * Pure bound/filter used by both the resolver and `agentSystemPrompt` itself: a caller that
 * hands the prompt an unbounded or hostile object still gets a small, envelope-safe vocabulary.
 */
export function boundTenantVocabulary(input: TenantVocabularyInput): TenantVocabulary | null {
  const contentTypesBudget = { value: TENANT_VOCABULARY_CONTENT_TYPE_CHAR_BUDGET };
  const localesBudget = { value: TENANT_VOCABULARY_LOCALE_CHAR_BUDGET };
  const contentTypes = takeBounded(
    input.contentTypes,
    CONTENT_TYPE_NAME,
    TENANT_VOCABULARY_CONTENT_TYPE_LIMIT,
    contentTypesBudget,
  );
  const locales = takeBounded(
    input.locales,
    LOCALE_TAG,
    TENANT_VOCABULARY_LOCALE_LIMIT,
    localesBudget,
  );
  const rawDefault = typeof input.defaultLocale === "string" ? input.defaultLocale.trim() : "";
  const defaultLocale = LOCALE_TAG.test(rawDefault) ? rawDefault : null;
  const truncated = input.truncated === true || contentTypes.truncated || locales.truncated;
  if (contentTypes.names.length === 0 && locales.names.length === 0 && defaultLocale === null) {
    return null;
  }
  return {
    // Render the default and enabled locales before the longer type list: if anything downstream
    // truncates the serialized block, the locale tags (needed to avoid a wrong locale) survive.
    defaultLocale,
    locales: locales.names,
    contentTypes: contentTypes.names,
    truncated,
  };
}

type VocabularyPorts = Pick<DocumentStorage, "findContentTypes" | "getTenantSettings">;

async function readContentTypeNames(
  documents: VocabularyPorts,
  orgId: string,
): Promise<{ names: unknown[]; truncated: boolean } | null> {
  try {
    const rows = await documents.findContentTypes(orgId, {
      limit: TENANT_VOCABULARY_CONTENT_TYPE_LIMIT,
      position: null,
    });
    return {
      names: rows.map((row) => (row as { name?: unknown } | null)?.name),
      truncated: rows.length > TENANT_VOCABULARY_CONTENT_TYPE_LIMIT,
    };
  } catch (cause) {
    noteSwallowed("ai-generation.prompts.tenant-vocabulary#content-types", cause);
    return null;
  }
}

async function readSettings(
  documents: VocabularyPorts,
  orgId: string,
): Promise<{ locales: readonly unknown[]; defaultLocale: unknown } | null> {
  try {
    const settings = await documents.getTenantSettings(orgId);
    if (!settings) return null;
    return {
      locales: Array.isArray(settings.locales) ? settings.locales : [],
      defaultLocale: settings.defaultLocale,
    };
  } catch (cause) {
    noteSwallowed("ai-generation.prompts.tenant-vocabulary#tenant-settings", cause);
    return null;
  }
}

/**
 * Resolve the typed prompt's tenant vocabulary through the existing documents port. Never throws
 * for storage failures: each read degrades independently and records the swallowed failure.
 */
export async function resolveTenantVocabulary(
  documents: Partial<VocabularyPorts>,
  orgId: string,
): Promise<TenantVocabulary | null> {
  const canReadContentTypes = typeof documents.findContentTypes === "function";
  const canReadSettings = typeof documents.getTenantSettings === "function";
  if (!canReadContentTypes && !canReadSettings) return null;

  const [contentTypes, settings] = await Promise.all([
    canReadContentTypes
      ? readContentTypeNames(documents as VocabularyPorts, orgId)
      : Promise.resolve(null),
    canReadSettings ? readSettings(documents as VocabularyPorts, orgId) : Promise.resolve(null),
  ]);

  return boundTenantVocabulary({
    contentTypes: contentTypes?.names ?? [],
    locales: settings?.locales ?? [],
    defaultLocale: settings?.defaultLocale ?? null,
    truncated: contentTypes?.truncated ?? false,
  });
}
