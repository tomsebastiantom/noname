import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { WriteAudit } from "@noname/auth";
import {
  ADMIN_LANGUAGE_BASE_LOCALE,
  type AdminLanguagePack,
  adminLanguagePackSchema,
} from "@noname/contracts";
import { canonicalLocaleTag } from "@noname/documents";
import { adminShellLabels } from "@noname/layout-defaults";
import {
  type AdminLanguagePropKind,
  type AdminLanguageService,
  type AdminLanguageVocabulary,
  validateAdminLanguagePack,
} from "../../../../server/src/domains/platform-admin/admin-language";
import { ADMIN_PANEL_SEEDS, ADMIN_ROUTE_SEEDS } from "./admin-registry-seed-data";
import {
  navigationMenuSeedDefinitions,
  type NavigationMenuSeedNode,
} from "./navigation-menu-seed-data";

/**
 * Admin-UI label-pack seed data (M3 mechanism, M4 owner data).
 *
 * Pattern-owned pack JSON lives in `./admin-language-packs/` (`en-US.json` base/identity pack +
 * alternate packs such as the `fr-CA.json` pilot). **Owner drop-in:** add or edit translation JSON in
 * that directory and re-run `pnpm seed:admin-language`; the command validates every pack against the
 * seeded admin routes/panels/shell vocabulary before upserting, is idempotent, and never rewrites
 * panel/route documents. Missing keys fall back per key through the resolution chain, so a partial
 * translation is valid; unknown keys, unknown elements/props, non-string/dynamic seed props and the
 * base pack with overrides are rejected.
 *
 * This mechanism does NOT claim full translations are complete: the pilot `fr-CA` pack is a seed
 * fixture covering the shell, every route title and the language panels; the owner's
 * translation JSON remains the deliverable for full coverage.
 */

/** Directory read by `pnpm seed:admin-language`. */
export const ADMIN_LANGUAGE_PACKS_DIR = fileURLToPath(
  new URL("./admin-language-packs/", import.meta.url),
);

export const ADMIN_LANGUAGE_SEED_ACTOR: WriteAudit = {
  actorType: "service",
  actorId: "seed:admin-language",
};

/**
 * Seed props that are structure/configuration/value defaults, never copy. A pack may not translate
 * them even though the seed value is a string: changing an action, href, segment, config enum or
 * value default would change behaviour/scope, not labels (RFC §7.4 "Label packs do not change page
 * structure, action schemas or component props"; plan P8). Non-string and dynamic (`$…`) props are
 * rejected separately.
 *
 * Audited against the seeded vocabulary (2026-12-24 review round 1): explicit keys are preferred
 * over broad suffix rules because many copy props legitimately contain `Default`/`Value`/`Example`.
 * The seed test `keeps known behaviour/scope/value-default props out of the translatable vocabulary`
 * pins these keys so a future seed prop reusing one cannot silently become translatable.
 */
const NON_TRANSLATABLE_PROP_KEYS = new Set([
  "action",
  "align",
  "direction",
  // Webhook subscription filter default (`"order.paid, *"`): a filter expression, not copy.
  "eventTypesDefault",
  "field",
  "format",
  "gap",
  "href",
  "key",
  "layout",
  "locale",
  "loginHref",
  "method",
  "name",
  "orgId",
  "path",
  "redirectPath",
  // Rich-text link default (`"https://"`): a URL prefix inserted into the editor, not copy.
  "richTextLinkDefault",
  // Layout/audience scope selector (`""` / `"default"`): selects which layout/branding audience a
  // definition targets, not copy.
  "segment",
  "slugSuffix",
  "statePath",
  // AI console surface selector (`models` / `tokens` / `usage`): a structural view choice, not copy.
  "surface",
  "target",
  // Platform onboarding's tenant-Languages deep link template (L2): a route target, not copy.
  "tenantLanguagesHrefTemplate",
  "type",
  "url",
  "value",
  "variant",
]);

/** Elements whose props are lifecycle/layout configuration, never copy. */
const NON_TRANSLATABLE_ELEMENT_TYPES = new Set(["MountAction", "StackBase"]);

const NON_TRANSLATABLE_PROP_SUFFIX = /(?:Href|Url|Path|Id)$/;

function translatablePropName(propName: string): boolean {
  return !NON_TRANSLATABLE_PROP_KEYS.has(propName) && !NON_TRANSLATABLE_PROP_SUFFIX.test(propName);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function looksDynamic(value: unknown): boolean {
  return isRecord(value) && Object.keys(value).some((key) => key.startsWith("$"));
}

/**
 * Build the pack-validation vocabulary from the seeded registry data and the base shell labels:
 *  - shell keys: the flat base shell label keys (`adminShellLabels`);
 *  - routes: each seeded route's stored seed key → its base `title`;
 *  - panels: each seeded SPEC panel's stored seed key → elementId → propName → kind. Capability
 *    panels have no spec copy and are therefore absent from the vocabulary (a pack cannot name
 *    them); MountAction/StackBase elements and structural/config string props are omitted (a pack
 *    naming them gets "unknown or non-translatable"); non-string props are recorded so the
 *    validator can say so explicitly; `$…` dynamic props are recorded as dynamic.
 */
export function adminLanguageVocabularyFromSeeds(): AdminLanguageVocabulary {
  const shellKeys = Object.entries(adminShellLabels)
    .filter(([, value]) => typeof value === "string")
    .map(([key]) => key);
  const routes: Record<string, { title: string }> = {};
  for (const route of ADMIN_ROUTE_SEEDS) {
    routes[route.seedKey] = { title: route.title };
  }
  const panels: Record<string, Record<string, Record<string, AdminLanguagePropKind>>> = {};
  for (const panel of ADMIN_PANEL_SEEDS) {
    if (panel.renderMode !== "spec" || !panel.spec) continue;
    const elements = isRecord(panel.spec.elements) ? panel.spec.elements : {};
    const elementMap: Record<string, Record<string, AdminLanguagePropKind>> = {};
    for (const [elementId, raw] of Object.entries(elements)) {
      if (!isRecord(raw)) continue;
      const type = typeof raw.type === "string" ? raw.type : "";
      const props = isRecord(raw.props) ? raw.props : {};
      const kinds: Record<string, AdminLanguagePropKind> = {};
      for (const [propName, value] of Object.entries(props)) {
        if (typeof value === "string") {
          if (!NON_TRANSLATABLE_ELEMENT_TYPES.has(type) && translatablePropName(propName)) {
            kinds[propName] = "string";
          }
          continue;
        }
        if (looksDynamic(value)) {
          kinds[propName] = "dynamic";
          continue;
        }
        kinds[propName] = "non-string";
      }
      elementMap[elementId] = kinds;
    }
    panels[panel.seedKey] = elementMap;
  }
  // Navigation overrides are keyed by the seeded menu-node id. Links and groups with a base label
  // are labelable; an intentionally unlabelled group is recorded as false so a pack naming it is
  // rejected instead of silently doing nothing.
  const navigation: Record<string, boolean> = {};
  const visitNavigation = (nodes: readonly NavigationMenuSeedNode[]): void => {
    for (const node of nodes) {
      if (node.kind === "group") {
        navigation[node.id] = typeof node.label === "string" && node.label.trim().length > 0;
        visitNavigation(node.children);
      } else {
        navigation[node.id] = true;
      }
    }
  };
  for (const definition of navigationMenuSeedDefinitions()) visitNavigation(definition.nodes);
  return { baseLocale: ADMIN_LANGUAGE_BASE_LOCALE, shellKeys, routes, panels, navigation };
}

/**
 * Parse, structurally validate and semantically validate one pack file's JSON against the seeded
 * vocabulary. Throws an error naming the file/locale and every issue; never partially accepts.
 */
export function validateAdminLanguagePackFile(
  fileLabel: string,
  raw: unknown,
  vocabulary: AdminLanguageVocabulary = adminLanguageVocabularyFromSeeds(),
): AdminLanguagePack {
  let parsed: AdminLanguagePack;
  try {
    parsed = adminLanguagePackSchema.parse(raw);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`admin language pack ${fileLabel}: ${detail}`, { cause: error });
  }
  const canonical = canonicalLocaleTag(parsed.locale);
  if (canonical !== parsed.locale) {
    throw new Error(
      `admin language pack ${fileLabel}: locale '${parsed.locale}' is not canonical (expected '${canonical ?? "a valid BCP 47 tag"}')`,
    );
  }
  try {
    return validateAdminLanguagePack(parsed, vocabulary);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`admin language pack ${fileLabel}: ${detail}`, { cause: error });
  }
}

/** Read and validate every `*.json` pack in one directory (default: the shipped pack directory). */
export function loadAdminLanguagePacks(
  directory: string = ADMIN_LANGUAGE_PACKS_DIR,
  vocabulary: AdminLanguageVocabulary = adminLanguageVocabularyFromSeeds(),
): AdminLanguagePack[] {
  const files = readdirSync(directory)
    .filter((name) => name.toLowerCase().endsWith(".json"))
    .sort((left, right) => left.localeCompare(right));
  if (files.length === 0) {
    throw new Error(`admin language packs: no *.json files found in ${directory}`);
  }
  const packs: AdminLanguagePack[] = [];
  const seen = new Map<string, string>();
  for (const file of files) {
    const fileLabel = file;
    let raw: unknown;
    try {
      // Read as UTF-8 (fs returns a replacement char on invalid bytes; the encoding guard in the
      // seed test asserts the shipped files are clean UTF-8 and contain real accents).
      raw = JSON.parse(readFileSync(join(directory, file), "utf8"));
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(`admin language pack ${fileLabel}: invalid JSON (${detail})`, {
        cause: error,
      });
    }
    const pack = validateAdminLanguagePackFile(fileLabel, raw, vocabulary);
    const duplicate = seen.get(pack.locale);
    if (duplicate) {
      throw new Error(
        `admin language pack ${fileLabel}: locale '${pack.locale}' is already defined by ${duplicate}`,
      );
    }
    seen.set(pack.locale, fileLabel);
    packs.push(pack);
  }
  if (!seen.has(ADMIN_LANGUAGE_BASE_LOCALE)) {
    throw new Error(
      `admin language packs: the base pack '${ADMIN_LANGUAGE_BASE_LOCALE}' is required (empty overrides)`,
    );
  }
  return packs;
}

export interface AdminLanguageSeedSummary {
  created: number;
  updated: number;
  unchanged: number;
  packs: Array<{ locale: string; outcome: "created" | "updated" | "unchanged" }>;
}

/**
 * Upsert validated packs through the platform-admin admin-language service. Idempotent: an unchanged
 * pack performs no write; a changed pack replaces its own row. It never touches panel/route
 * documents or the platform fallback setting.
 */
export async function seedAdminLanguagePacks(
  service: Pick<AdminLanguageService, "upsertPack">,
  packs: readonly AdminLanguagePack[],
  options: { actor?: WriteAudit; log?: (line: string) => void } = {},
): Promise<AdminLanguageSeedSummary> {
  const actor = options.actor ?? ADMIN_LANGUAGE_SEED_ACTOR;
  const log = options.log ?? (() => undefined);
  const summary: AdminLanguageSeedSummary = {
    created: 0,
    updated: 0,
    unchanged: 0,
    packs: [],
  };
  for (const pack of packs) {
    const outcome = await service.upsertPack(pack, actor);
    summary[outcome] += 1;
    summary.packs.push({ locale: pack.locale, outcome });
    log(`admin language pack ${pack.locale}: ${outcome}`);
  }
  return summary;
}
