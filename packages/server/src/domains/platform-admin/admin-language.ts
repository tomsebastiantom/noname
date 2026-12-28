import { isDeepStrictEqual } from "node:util";
import type { WriteAudit } from "@noname/auth";
import {
  ADMIN_LANGUAGE_BASE_LOCALE,
  type AdminLanguageOption,
  type AdminLanguagePack,
  type AdminManifestNavigation,
  type AdminManifestPanel,
  type AdminManifestRoute,
  type MenuGroup,
  type MenuLink,
  type MenuNode,
  adminLanguagePackSchema,
  type DisplayLanguageStateDto,
  type PlatformAdminLanguageDto,
  siteLocaleAutonym,
  type UserPreferencesStateDto,
} from "@noname/contracts";
import { adminShellLabels, siteLocalesLabels } from "@noname/layout-defaults";
import { ValidationError } from "../../kernel/errors/domain-error";

/**
 * Admin-UI language: pure resolver, pack validator, manifest merge and the storage-facing service
 * (`RFC-LOCALE-ONBOARDING-AND-ADMIN-LANGUAGE` D6–D9/D13/D16/D17, plan P7–P10).
 *
 * Ownership rules encoded here:
 *  - admin labels are platform data; resolution never reads a tenant's `defaultLocale`/`locales`;
 *  - the effective locale is `preference → platform fallback → base`, resolved per request;
 *  - a missing key falls back per key through the same chain (preference pack → fallback pack →
 *    base source), except that when the effective locale IS the base locale the base source wins
 *    directly (an explicit base-language preference must not silently turn into the fallback pack);
 *  - packs only override label strings that exist as plain strings in the seeded/projected specs;
 *    absent elements, panels and props are skipped, never synthesized.
 */

const BASE_SHELL_LABELS: Readonly<Record<string, string>> = adminShellLabels;

/**
 * Base labels for the shared tenant Languages form (`SiteLocalesForm`). The platform console's
 * per-tenant Languages disclosure renders that same form outside its own route, and the platform
 * manifest never includes the tenant-surface `admin_site_locales` route/panel (surface projection),
 * so the resolved labels are carried in `adminLanguage.siteLocalesLabels` for BOTH manifests.
 */
const BASE_SITE_LOCALES_LABELS: Readonly<Record<string, string>> = siteLocalesLabels;
/** Stored seed identity of the Languages panel + the element whose props `SiteLocalesForm` reads. */
const SITE_LOCALES_PANEL_KEY = "admin_panel.admin_site_locales";
const SITE_LOCALES_ELEMENT_ID = "siteLocales";

/**
 * The locale's autonym from the shared supported-site-locale registry (`@noname/contracts`
 * `siteLocaleAutonym`: explicit registry name, then `Intl.DisplayNames`, then the tag itself). Admin
 * packs are independent of site-locale enablement (D9), but the display vocabulary is shared so an
 * admin option and a signup/Languages option name a locale the same way. Empty input (impossible for
 * a schema-validated pack locale) falls back to the raw tag rather than an empty label.
 */
export function adminLanguageAutonym(locale: string): string {
  return siteLocaleAutonym(locale) || locale;
}

// ---------------------------------------------------------------------------------------------
// Storage port
// ---------------------------------------------------------------------------------------------

export interface AdminLanguagePackRecord {
  locale: string;
  pack: AdminLanguagePack;
  updatedAt: Date;
  updatedBy: string | null;
}

export interface AdminLanguageStore {
  listPacks(): Promise<AdminLanguagePackRecord[]>;
  getPack(locale: string): Promise<AdminLanguagePackRecord | null>;
  upsertPack(input: {
    pack: AdminLanguagePack;
    updatedBy: string | null;
    at: Date;
  }): Promise<AdminLanguagePackRecord>;
  getFallback(): Promise<string | null>;
  setFallback(input: {
    fallbackLocale: string | null;
    updatedBy: string | null;
    at: Date;
  }): Promise<void>;
  getDisplayLocale(userId: string): Promise<string | null>;
  setDisplayLocale(input: {
    userId: string;
    displayLocale: string | null;
    at: Date;
  }): Promise<void>;
}

// ---------------------------------------------------------------------------------------------
// Pure resolver
// ---------------------------------------------------------------------------------------------

export interface AdminLanguageResolutionInput {
  /** Stored user preference (may be stale or null). */
  preference: string | null;
  /** Stored platform fallback (may be stale or null). */
  fallbackLocale: string | null;
  /** Every seeded pack. */
  packs: readonly AdminLanguagePack[];
  baseLocale?: string;
  baseShellLabels?: Readonly<Record<string, string>>;
}

export interface ResolvedAdminLanguageLayer {
  locale: string;
  pack: AdminLanguagePack;
}

export interface ResolvedAdminLanguage {
  /** Stored preference when it names a seeded pack, else null. */
  preference: string | null;
  /** Stored platform fallback when it names a seeded pack, else null. */
  fallbackLocale: string | null;
  baseLocale: string;
  effectiveLocale: string;
  /**
   * Packs to apply in precedence order. The first layer is the effective pack (when the effective
   * locale is a seeded non-base locale); a fallback layer follows only when the effective locale
   * came from the preference. Base source copy is always the final fallback after these layers.
   */
  layers: readonly ResolvedAdminLanguageLayer[];
  /** Resolved flat shell labels: base shell labels with the layers applied (known keys only). */
  shell: Record<string, string>;
  /**
   * Resolved flat labels for the shared tenant `SiteLocalesForm` (`siteLocalesLabels` key set):
   * base English labels + the `admin_panel.admin_site_locales.siteLocales` pack block, applied with
   * the same first-layer-wins per-key chain as routes/panels. Carried by both platform and tenant
   * manifests so the platform console's per-tenant Languages disclosure localizes even though the
   * tenant-surface Languages route/panel is not part of the platform manifest.
   */
  siteLocalesLabels: Record<string, string>;
}

/**
 * Resolve the flat `SiteLocalesForm` label props from the ordered layers: start from the base
 * `siteLocalesLabels` bundle, then apply each layer's `admin_panel.admin_site_locales.siteLocales`
 * overrides first-layer-wins per key (preference pack → fallback pack). Only base label keys can be
 * overridden; the base source is the final value for any key no pack names. No `orgId`, behaviour
 * paths or seed keys can enter this map.
 */
export function resolveAdminSiteLocalesLabels(
  layers: readonly ResolvedAdminLanguageLayer[],
  baseLabels: Readonly<Record<string, string>> = BASE_SITE_LOCALES_LABELS,
): Record<string, string> {
  const labels: Record<string, string> = { ...baseLabels };
  const overridden = new Set<string>();
  for (const layer of layers) {
    const props = layer.pack.panels?.[SITE_LOCALES_PANEL_KEY]?.[SITE_LOCALES_ELEMENT_ID];
    if (!props) continue;
    for (const [key, value] of Object.entries(props)) {
      if (overridden.has(key) || !Object.hasOwn(baseLabels, key)) continue;
      labels[key] = value;
      overridden.add(key);
    }
  }
  return labels;
}

/**
 * Resolve the effective admin locale and the ordered pack layers for one caller.
 *
 * - `preference` wins when it names a seeded pack; otherwise the platform `fallbackLocale`; otherwise
 *   the base locale. A stale preference/fallback (pack removed) is ignored, never fatal.
 * - Per-key fallback: when the effective locale is a non-base preference pack, a key the preference
 *   pack omits is looked up in the platform fallback pack (when that names a different seeded pack)
 *   and then in the base source. When the effective locale came from the fallback or is base, the
 *   fallback pack is not applied a second time; an explicit base-language preference resolves to
 *   base source, never to the platform fallback pack.
 */
export function resolveAdminLanguage(input: AdminLanguageResolutionInput): ResolvedAdminLanguage {
  const baseLocale = input.baseLocale ?? ADMIN_LANGUAGE_BASE_LOCALE;
  const baseShell = input.baseShellLabels ?? BASE_SHELL_LABELS;
  const packs = new Map(input.packs.map((pack) => [pack.locale, pack]));
  const preference = input.preference && packs.has(input.preference) ? input.preference : null;
  const fallbackLocale =
    input.fallbackLocale && packs.has(input.fallbackLocale) ? input.fallbackLocale : null;
  const effectiveLocale = preference ?? fallbackLocale ?? baseLocale;

  const layers: ResolvedAdminLanguageLayer[] = [];
  const pushLayer = (locale: string | null): void => {
    if (!locale) return;
    if (layers.some((layer) => layer.locale === locale)) return;
    const pack = packs.get(locale);
    if (pack) layers.push({ locale, pack });
  };

  if (effectiveLocale !== baseLocale) {
    pushLayer(effectiveLocale);
    // Per-key fallback only applies beneath a preference pack. If the effective locale is the
    // fallback pack itself there is no second alternate layer before base source.
    if (preference && fallbackLocale && fallbackLocale !== preference) pushLayer(fallbackLocale);
  } else {
    // Base source is the effective locale: apply the base pack only if it exists (validation
    // requires it to be empty overrides, so it cannot pin stale English over operator edits). The
    // platform fallback pack does NOT override an explicit base-language preference.
    pushLayer(baseLocale);
  }

  const shell: Record<string, string> = { ...baseShell };
  // First layer wins per shell key (preference pack, then fallback pack), mirroring the per-key
  // route/panel fallback; the base source is the final value for any key no pack names.
  const shellOverridden = new Set<string>();
  for (const layer of layers) {
    for (const [key, value] of Object.entries(layer.pack.shell ?? {})) {
      // Only flat base shell labels exist; an unknown key is ignored defensively (the seed
      // validator rejects it). Never invent a shell prop the shell component does not read.
      if (shellOverridden.has(key) || !Object.hasOwn(baseShell, key)) continue;
      shell[key] = value;
      shellOverridden.add(key);
    }
  }

  return {
    preference,
    fallbackLocale,
    baseLocale,
    effectiveLocale,
    layers,
    shell,
    siteLocalesLabels: resolveAdminSiteLocalesLabels(layers),
  };
}

/** Build the selectable options: every seeded pack, base first, then by locale. Never site locales. */
export function adminLanguageOptions(
  packs: readonly AdminLanguagePack[],
  baseLocale: string = ADMIN_LANGUAGE_BASE_LOCALE,
): AdminLanguageOption[] {
  const base = packs.find((pack) => pack.locale === baseLocale);
  const rest = packs
    .filter((pack) => pack.locale !== baseLocale)
    .sort((left, right) => left.locale.localeCompare(right.locale));
  const options: AdminLanguageOption[] = [];
  if (base) {
    options.push({ locale: base.locale, label: adminLanguageAutonym(base.locale), isBase: true });
  }
  for (const pack of rest) {
    options.push({ locale: pack.locale, label: adminLanguageAutonym(pack.locale) });
  }
  return options;
}

// ---------------------------------------------------------------------------------------------
// Pack validation against a seeded vocabulary
// ---------------------------------------------------------------------------------------------

/** Seed prop classification: only plain string copy may be translated. */
export type AdminLanguagePropKind = "string" | "dynamic" | "non-string";

export interface AdminLanguageVocabulary {
  baseLocale: string;
  /** Flat base shell label keys (string-valued). */
  shellKeys: readonly string[];
  /** Base route seed key → its base section (the sidebar grouping key). */
  routes: Readonly<Record<string, { section: string }>>;
  /** Base panel seed key → elementId → propName → what the seed prop is. */
  panels: Readonly<
    Record<string, Readonly<Record<string, Readonly<Record<string, AdminLanguagePropKind>>>>>
  >;
  /**
   * Base navigation node id → whether a pack may label it. Links and labelled groups are true;
   * structural unlabelled groups are false (a pack may never add a group label).
   */
  navigation?: Readonly<Record<string, boolean>>;
}

export interface AdminLanguagePackValidationIssue {
  path: string;
  message: string;
}

export class AdminLanguagePackValidationError extends Error {
  readonly locale: string;
  readonly issues: readonly AdminLanguagePackValidationIssue[];
  constructor(locale: string, issues: readonly AdminLanguagePackValidationIssue[]) {
    super(
      `admin language pack '${locale}' is invalid: ${issues
        .map((issue) => `${issue.path}: ${issue.message}`)
        .join("; ")}`,
    );
    this.name = "AdminLanguagePackValidationError";
    this.locale = locale;
    this.issues = issues;
  }
}

/** A translated value must be text, never a renderer dynamic expression or blank. */
function valueIssue(value: string): string | null {
  if (!value.trim()) return "must not be blank";
  if (/^\s*\$/.test(value)) return "must be literal text, not a $-dynamic expression";
  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Semantic validation of one parsed pack against the seeded route/panel/shell vocabulary.
 *
 * Rejects: unknown shell/route/panel/element/prop keys; overrides for non-string or dynamic seed
 * props; translated `path`/`surface`/`requiredPermissions` (the strict route schema already refuses
 * them); a non-empty base pack; and an inconsistent section translation — if a pack translates one
 * route's base section, every seeded route in that base section must map to the same translated
 * section, otherwise the sidebar would split one section into two (plan §6 trap 9).
 */
export function adminLanguagePackIssues(
  pack: AdminLanguagePack,
  vocabulary: AdminLanguageVocabulary,
): AdminLanguagePackValidationIssue[] {
  const issues: AdminLanguagePackValidationIssue[] = [];
  const shellKeys = new Set(vocabulary.shellKeys);

  if (pack.locale === vocabulary.baseLocale) {
    // The base pack is the identity/no-override pack: base copy is the source, so a non-empty base
    // pack would pin translations over operator-edited base values and defeat the base-source rule.
    for (const key of Object.keys(pack.shell ?? {})) {
      issues.push({
        path: `shell.${key}`,
        message: `base pack '${pack.locale}' must have empty overrides`,
      });
    }
    for (const key of Object.keys(pack.routes ?? {})) {
      issues.push({
        path: `routes.${key}`,
        message: `base pack '${pack.locale}' must have empty overrides`,
      });
    }
    for (const key of Object.keys(pack.panels ?? {})) {
      issues.push({
        path: `panels.${key}`,
        message: `base pack '${pack.locale}' must have empty overrides`,
      });
    }
    for (const key of Object.keys(pack.navigation ?? {})) {
      issues.push({
        path: `navigation.${key}`,
        message: `base pack '${pack.locale}' must have empty overrides`,
      });
    }
  }

  for (const [key, value] of Object.entries(pack.shell ?? {})) {
    if (!shellKeys.has(key)) {
      issues.push({ path: `shell.${key}`, message: "unknown shell label key" });
      continue;
    }
    const bad = valueIssue(value);
    if (bad) issues.push({ path: `shell.${key}`, message: bad });
  }

  // Section consistency needs the whole route map before judging one entry. `adminNavSections`
  // groups by the *resulting* section string, so a pack may neither split one base section nor
  // merge two base sections (directly, or by reusing another base section's resulting label).
  const baseSections = new Map<string, string[]>();
  for (const [key, base] of Object.entries(vocabulary.routes)) {
    const list = baseSections.get(base.section) ?? [];
    list.push(key);
    baseSections.set(base.section, list);
  }
  const translatedSections = new Map<string, string>();
  /** Translated label → the base section that claimed it (for collision diagnostics). */
  const translationOwner = new Map<string, string>();
  for (const [key, override] of Object.entries(pack.routes ?? {})) {
    const base = vocabulary.routes[key];
    if (!base) {
      issues.push({ path: `routes.${key}`, message: "unknown route seed key" });
      continue;
    }
    if (override.title !== undefined) {
      const bad = valueIssue(override.title);
      if (bad) issues.push({ path: `routes.${key}.title`, message: bad });
    }
    if (override.section !== undefined) {
      const bad = valueIssue(override.section);
      if (bad) {
        issues.push({ path: `routes.${key}.section`, message: bad });
        continue;
      }
      if (override.section !== base.section) {
        const already = translatedSections.get(base.section);
        if (already !== undefined && already !== override.section) {
          issues.push({
            path: `routes.${key}.section`,
            message: `base section '${base.section}' is translated to both '${already}' and '${override.section}'`,
          });
        } else if (already === undefined) {
          const owner = translationOwner.get(override.section);
          if (owner !== undefined && owner !== base.section) {
            issues.push({
              path: `routes.${key}.section`,
              message: `translated section '${override.section}' is already used by base section '${owner}' (two base sections would merge into one sidebar group)`,
            });
          }
          translatedSections.set(base.section, override.section);
          if (owner === undefined) translationOwner.set(override.section, base.section);
        }
      }
    }
  }
  for (const [baseSection, translated] of translatedSections) {
    for (const key of baseSections.get(baseSection) ?? []) {
      const override = pack.routes?.[key];
      if (override?.section !== translated) {
        issues.push({
          path: `routes.${key}.section`,
          message: `every route in base section '${baseSection}' must translate to section '${translated}' (sidebar grouping uses the translated section)`,
        });
      }
    }
  }
  // A translated section label may not equal another base section's *resulting* label: e.g. moving
  // every `Account` route to `"Platform"` while `Platform` stays `"Platform"` would merge the two
  // sidebar groups even though only one base section was "translated". (Two translated sections
  // sharing a label are already reported above, so skip those here to avoid duplicate issues.)
  const resultingSections = new Map<string, string>();
  for (const baseSection of baseSections.keys()) {
    resultingSections.set(baseSection, translatedSections.get(baseSection) ?? baseSection);
  }
  for (const [baseSection, translated] of translatedSections) {
    for (const [otherSection, otherResult] of resultingSections) {
      if (otherSection === baseSection || otherResult !== translated) continue;
      if (translatedSections.get(otherSection) === translated) continue;
      const offendingKey =
        (baseSections.get(baseSection) ?? []).find(
          (key) => pack.routes?.[key]?.section === translated,
        ) ?? baseSections.get(baseSection)?.[0];
      if (!offendingKey) continue;
      issues.push({
        path: `routes.${offendingKey}.section`,
        message: `translated section '${translated}' collides with base section '${otherSection}' (sidebar groups would merge)`,
      });
    }
  }

  for (const [panelKey, elementOverrides] of Object.entries(pack.panels ?? {})) {
    const elementVocabulary = vocabulary.panels[panelKey];
    if (!elementVocabulary) {
      issues.push({ path: `panels.${panelKey}`, message: "unknown panel seed key" });
      continue;
    }
    for (const [elementId, propOverrides] of Object.entries(elementOverrides)) {
      const props = elementVocabulary[elementId];
      if (!props) {
        issues.push({
          path: `panels.${panelKey}.${elementId}`,
          message: "unknown panel element id",
        });
        continue;
      }
      for (const [propName, value] of Object.entries(propOverrides)) {
        const kind = props[propName];
        if (kind === undefined) {
          issues.push({
            path: `panels.${panelKey}.${elementId}.${propName}`,
            message: "unknown or non-translatable panel prop",
          });
          continue;
        }
        if (kind !== "string") {
          issues.push({
            path: `panels.${panelKey}.${elementId}.${propName}`,
            message:
              kind === "dynamic"
                ? "cannot translate a dynamic ($-expression) seed prop"
                : "cannot translate a non-string seed prop",
          });
          continue;
        }
        const bad = valueIssue(value);
        if (bad) issues.push({ path: `panels.${panelKey}.${elementId}.${propName}`, message: bad });
      }
    }
  }

  // Navigation labels are keyed by stable node id and applied only after the server projects the
  // menus: a key outside the seeded node vocabulary, or one naming a structural unlabelled group,
  // is a pack authoring error. A valid key for a node that projection later prunes is not an error
  // here; application simply has no surviving node to label.
  for (const [nodeId, value] of Object.entries(pack.navigation ?? {})) {
    const labelable = vocabulary.navigation?.[nodeId];
    if (labelable === undefined) {
      issues.push({ path: `navigation.${nodeId}`, message: "unknown navigation node id" });
      continue;
    }
    if (labelable === false) {
      issues.push({
        path: `navigation.${nodeId}`,
        message: "cannot label a structural unlabelled group",
      });
      continue;
    }
    const bad = valueIssue(value);
    if (bad) issues.push({ path: `navigation.${nodeId}`, message: bad });
  }

  return issues;
}

/** Parse structurally and validate semantically; throws `AdminLanguagePackValidationError`. */
export function validateAdminLanguagePack(
  raw: unknown,
  vocabulary: AdminLanguageVocabulary,
): AdminLanguagePack {
  const pack = adminLanguagePackSchema.parse(raw);
  const issues = adminLanguagePackIssues(pack, vocabulary);
  if (issues.length > 0) throw new AdminLanguagePackValidationError(pack.locale, issues);
  return pack;
}

// ---------------------------------------------------------------------------------------------
// Manifest merge (applied AFTER surface/permission/extension projection)
// ---------------------------------------------------------------------------------------------

export interface AdminLanguageManifestRouteInput {
  /** Internal seed identity (`documents.key`); never serialized into the manifest. */
  seedKey: string | null;
  route: AdminManifestRoute;
}

export interface AdminLanguageManifestPanelInput {
  /** Internal seed identity (`documents.key`); never serialized into the manifest. */
  seedKey: string | null;
  panel: AdminManifestPanel;
}

/**
 * Apply the resolved pack layers to already-projected manifest routes and panels.
 *
 * The seed keys are internal inputs and are not copied into the returned objects. Overrides are
 * applied with first-layer-wins semantics (preference pack, then fallback pack). Routes override
 * only `title`/`section`. Panels override only an existing element's prop when the projected value
 * is a plain string — a projected-away element/panel, a removed prop or a dynamic prop is skipped
 * with base copy, never synthesized or resurrected.
 */
export function applyAdminLanguageToManifest(input: {
  routes: readonly AdminLanguageManifestRouteInput[];
  panels: readonly AdminLanguageManifestPanelInput[];
  resolved: ResolvedAdminLanguage;
}): { routes: AdminManifestRoute[]; panels: AdminManifestPanel[] } {
  const { resolved } = input;

  const routeOverrides = (key: string): { title?: string; section?: string } => {
    let title: string | undefined;
    let section: string | undefined;
    for (const layer of resolved.layers) {
      const override = layer.pack.routes?.[key];
      if (!override) continue;
      if (title === undefined && override.title !== undefined) title = override.title;
      if (section === undefined && override.section !== undefined) section = override.section;
    }
    return {
      ...(title === undefined ? {} : { title }),
      ...(section === undefined ? {} : { section }),
    };
  };

  const routes = input.routes.map(({ seedKey, route }) => {
    if (!seedKey) return route;
    const override = routeOverrides(seedKey);
    if (override.title === undefined && override.section === undefined) return route;
    return { ...route, ...override };
  });

  const panelElementOverrides = (key: string): Record<string, Record<string, string>> | null => {
    let merged: Record<string, Record<string, string>> | null = null;
    for (const layer of resolved.layers) {
      const panel = layer.pack.panels?.[key];
      if (!panel) continue;
      merged ??= {};
      for (const [elementId, props] of Object.entries(panel)) {
        let target = merged[elementId];
        if (!target) {
          target = {};
          merged[elementId] = target;
        }
        for (const [propName, value] of Object.entries(props)) {
          if (!(propName in target)) target[propName] = value;
        }
      }
    }
    return merged;
  };

  const panels = input.panels.map(({ seedKey, panel }) => {
    if (!seedKey || panel.renderMode !== "spec" || !panel.spec) return panel;
    const overrides = panelElementOverrides(seedKey);
    if (!overrides) return panel;
    const spec = structuredClone(panel.spec);
    let changed = false;
    for (const [elementId, propOverrides] of Object.entries(overrides)) {
      const element = spec.elements[elementId];
      if (!isRecord(element)) continue;
      const props = isRecord(element.props) ? element.props : null;
      if (!props) continue;
      for (const [propName, value] of Object.entries(propOverrides)) {
        // Only override a plain string prop that is already part of the projected element: a
        // removed prop or a dynamic expression keeps its projected value/base copy.
        if (typeof props[propName] !== "string") continue;
        props[propName] = value;
        changed = true;
      }
    }
    return changed ? { ...panel, spec } : panel;
  });

  return { routes, panels };
}

/**
 * Apply the resolved pack layers' `navigation` node-id overrides to the ALREADY-PROJECTED menu
 * trees (RFC admin navigation, L140).
 *
 * The input contains only nodes that survived route projection/pruning, so a pack key for a removed
 * route or empty group has no node to match and cannot resurrect it. Overrides are first-layer-wins
 * and only apply to a node that already renders a label: a link (projection defaults its label to
 * the target route title) or a labelled group. A structural unlabelled group is never given a label
 * by a pack.
 */
export function applyAdminLanguageToNavigation(
  navigation: AdminManifestNavigation,
  resolved: ResolvedAdminLanguage,
): AdminManifestNavigation {
  const overrideFor = (nodeId: string): string | undefined => {
    for (const layer of resolved.layers) {
      const value = layer.pack.navigation?.[nodeId];
      if (value !== undefined) return value;
    }
    return undefined;
  };
  const hasRenderedLabel = (node: { label?: string | null }): node is { label: string } =>
    typeof node.label === "string" && node.label.trim().length > 0;
  const applyNode = (node: MenuNode): MenuNode => {
    if (node.kind === "group") {
      const override = overrideFor(node.id);
      const next: MenuGroup = hasRenderedLabel(node)
        ? { ...node, ...(override === undefined ? {} : { label: override }) }
        : node;
      return { ...next, children: next.children.map(applyNode) };
    }
    const override = overrideFor(node.id);
    const next: MenuLink = hasRenderedLabel(node)
      ? { ...node, ...(override === undefined ? {} : { label: override }) }
      : node;
    return next;
  };
  return {
    menus: navigation.menus.map((menu) => ({ id: menu.id, nodes: menu.nodes.map(applyNode) })),
  };
}

// ---------------------------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------------------------

export interface AdminLanguageServiceDeps {
  store: AdminLanguageStore;
  baseLocale?: string;
  baseShellLabels?: Readonly<Record<string, string>>;
  now?: () => Date;
}

export interface AdminLanguageService {
  /** Every seeded pack (base first, then locale order). */
  listPacks(): Promise<AdminLanguagePack[]>;
  /** The authenticated caller's own account preference state. Self-only: there is no target id. */
  getSelfState(userId: string): Promise<UserPreferencesStateDto>;
  /** Set (`locale`) or clear (`null`) the caller's display language; non-null names a seeded pack. */
  setUserPreference(userId: string, locale: string | null): Promise<UserPreferencesStateDto>;
  /** The platform fallback state (options are all seeded packs). */
  getPlatformState(): Promise<PlatformAdminLanguageDto>;
  /** Set (`locale`) or clear (`null`) the platform fallback; non-null must name a seeded pack. */
  setPlatformFallback(locale: string | null, actor: WriteAudit): Promise<PlatformAdminLanguageDto>;
  /** Per-request resolution for one caller's manifest (null user → no preference layer). */
  resolveForManifest(userId: string | null): Promise<ResolvedAdminLanguage>;
  /** Seed helper: validate structure/base-pack rule and upsert idempotently. */
  upsertPack(
    pack: AdminLanguagePack,
    actor: WriteAudit,
  ): Promise<"created" | "updated" | "unchanged">;
}

export function createAdminLanguageService(deps: AdminLanguageServiceDeps): AdminLanguageService {
  const baseLocale = deps.baseLocale ?? ADMIN_LANGUAGE_BASE_LOCALE;
  const baseShellLabels = deps.baseShellLabels ?? BASE_SHELL_LABELS;
  const now = deps.now ?? (() => new Date());

  async function seededPacks(): Promise<AdminLanguagePack[]> {
    const records = await deps.store.listPacks();
    const packs = records.map((record) => adminLanguagePackSchema.parse(record.pack));
    return packs.sort((left, right) => {
      if (left.locale === baseLocale) return -1;
      if (right.locale === baseLocale) return 1;
      return left.locale.localeCompare(right.locale);
    });
  }

  async function resolveState(userId: string | null): Promise<{
    packs: AdminLanguagePack[];
    resolved: ResolvedAdminLanguage;
    storedPreference: string | null;
  }> {
    const [packs, fallbackLocale, storedPreference] = await Promise.all([
      seededPacks(),
      deps.store.getFallback(),
      userId === null ? Promise.resolve<string | null>(null) : deps.store.getDisplayLocale(userId),
    ]);
    const resolved = resolveAdminLanguage({
      preference: storedPreference,
      fallbackLocale,
      packs,
      baseLocale,
      baseShellLabels,
    });
    return { packs, resolved, storedPreference };
  }

  const getSelfState: AdminLanguageService["getSelfState"] = async (userId) => {
    const { packs, resolved, storedPreference } = await resolveState(userId);
    const displayLanguage: DisplayLanguageStateDto = {
      effectiveLocale: resolved.effectiveLocale,
      fallbackLocale: resolved.fallbackLocale,
      baseLocale: resolved.baseLocale,
      options: adminLanguageOptions(packs, baseLocale),
    };
    return {
      // The stored personal value is reported verbatim, even when its pack is currently absent;
      // `displayLanguage.effectiveLocale` is the resolved chain and is what labels use.
      preferences: { displayLocale: storedPreference },
      displayLanguage,
    };
  };

  const getPlatformState: AdminLanguageService["getPlatformState"] = async () => {
    const [packs, fallbackLocale] = await Promise.all([seededPacks(), deps.store.getFallback()]);
    const usable =
      fallbackLocale && packs.some((pack) => pack.locale === fallbackLocale)
        ? fallbackLocale
        : null;
    return {
      fallbackLocale: usable,
      baseLocale,
      options: adminLanguageOptions(packs, baseLocale),
    };
  };

  return {
    async listPacks() {
      return seededPacks();
    },

    getSelfState,

    async setUserPreference(userId, locale) {
      const normalized = locale === null ? null : locale.trim();
      if (normalized !== null) {
        const packs = await seededPacks();
        if (!packs.some((pack) => pack.locale === normalized)) {
          throw new ValidationError("locale", "Select a seeded display language pack.");
        }
      }
      await deps.store.setDisplayLocale({
        userId,
        displayLocale: normalized,
        at: now(),
      });
      return getSelfState(userId);
    },

    getPlatformState,

    async setPlatformFallback(locale, actor) {
      const normalized = locale === null ? null : locale.trim();
      if (normalized !== null) {
        const packs = await seededPacks();
        if (!packs.some((pack) => pack.locale === normalized)) {
          throw new ValidationError("fallbackLocale", "Select a seeded admin language pack.");
        }
      }
      await deps.store.setFallback({
        fallbackLocale: normalized,
        updatedBy: actor.actorId,
        at: now(),
      });
      return getPlatformState();
    },

    async resolveForManifest(userId) {
      const { resolved } = await resolveState(userId);
      return resolved;
    },

    async upsertPack(rawPack, actor) {
      const pack = adminLanguagePackSchema.parse(rawPack);
      const baseEmpty =
        Object.keys(pack.shell ?? {}).length === 0 &&
        Object.keys(pack.routes ?? {}).length === 0 &&
        Object.keys(pack.panels ?? {}).length === 0 &&
        Object.keys(pack.navigation ?? {}).length === 0;
      if (pack.locale === baseLocale && !baseEmpty) {
        throw new ValidationError(
          "pack",
          `the base admin language pack '${baseLocale}' must have empty overrides`,
        );
      }
      const existing = await deps.store.getPack(pack.locale);
      if (existing && isDeepStrictEqual(existing.pack, pack)) return "unchanged";
      await deps.store.upsertPack({ pack, updatedBy: actor.actorId, at: now() });
      return existing ? "updated" : "created";
    },
  };
}
