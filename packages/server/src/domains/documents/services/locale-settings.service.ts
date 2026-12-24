import { createHash } from "node:crypto";
import type {
  SiteLocaleMigrationPreviewDto,
  SiteLocaleMigrationRequest,
  SiteLocaleMigrationRouteDto,
  SiteLocaleSettingsDto,
  SiteLocaleSettingsUpdate,
  SiteLocaleUsage,
} from "@noname/contracts";
import {
  canonicalLocaleTag,
  canonicalSiteLocale,
  isSupportedSiteLocale,
  localePrefixOwner,
  localeUrlPrefix,
  localizedRouteUrl,
  MISSING_LOCALE_POLICIES,
  type MissingLocalePolicy,
  normalizeLocalizedPath,
  parseLocaleList,
  pathConflictsWithLocalePrefix,
  resolveConfiguredSiteLocales,
  type SiteLocaleConfig,
} from "@noname/documents";
import { normalizeStoreSlug } from "@noname/shared";
import type {
  RouteDocumentStore,
  SiteLocaleActor,
  SiteLocaleInitializeInput,
  SiteLocaleSettingsService,
  SiteSlugClaimer,
  SiteSlugClaimPatch,
  TenantSettingsService,
  TenantSettingsView,
} from "../../../kernel/documents/ports";
import {
  ConflictError,
  ServiceUnavailableError,
  ValidationError,
} from "../../../kernel/errors/domain-error";

const ROUTE_PAGE_SIZE = 500;
const MAX_PREVIEW_CHANGES = 100;

type RouteRow = Awaited<ReturnType<RouteDocumentStore["listRouteRows"]>>[number];

function routePath(row: RouteRow): string | null {
  return typeof row.data.path === "string" ? normalizeLocalizedPath(row.data.path) : null;
}

function routeLocale(row: RouteRow): string | null {
  return typeof row.data.locale === "string" ? canonicalLocaleTag(row.data.locale) : null;
}

function isLivePublicCandidate(row: RouteRow): boolean {
  return row.status !== "archived" && row.environment === "live";
}

/** A stored slug, trimmed; absent/blank means "the settings document never received its identity". */
function storedSlugOf(current: { slug?: string | null }): string | null {
  const slug = typeof current.slug === "string" ? current.slug.trim() : "";
  return slug === "" ? null : slug;
}

const DEFAULT_ACTOR: SiteLocaleActor = {
  actorId: "locale-settings",
  actorType: "service",
  via: "platform",
};

/** Describe every normalization the configured function performed on a stored row. */
function localeConfigRepairNotes(raw: Awaited<ReturnType<TenantSettingsService["get"]>>): string[] {
  const notes: string[] = [];
  // The stored jsonb is untyped: a hand-edited/wrong-shaped value must produce a repair note, not a crash.
  const storedLocales = Array.isArray(raw.locales) ? raw.locales : [];
  if (raw.locales != null && !Array.isArray(raw.locales)) {
    notes.push("The stored locale list was not an array and was ignored.");
  }
  const parsed = parseLocaleList(storedLocales);
  if (parsed.invalid.length > 0) {
    notes.push(`Invalid locale tag(s) were ignored: ${parsed.invalid.join(", ")}.`);
  }
  const canonicalValid = storedLocales
    .map((locale) => canonicalLocaleTag(locale))
    .filter((locale): locale is string => locale !== null);
  if (canonicalValid.length > new Set(canonicalValid).size) {
    notes.push("Duplicate locale entries were removed.");
  }
  const canonicalDefault = canonicalLocaleTag(raw.defaultLocale);
  if (!canonicalDefault) {
    if (typeof raw.defaultLocale === "string" && raw.defaultLocale.trim() !== "") {
      notes.push("The stored default locale was invalid; no default is configured.");
    }
  } else if (!parsed.locales.includes(canonicalDefault)) {
    notes.push(
      `The stored default locale ${canonicalDefault} was not enabled; no default is configured.`,
    );
  }
  const rawPolicy = raw.missingLocalePolicy as string | undefined;
  if (
    rawPolicy !== undefined &&
    !(MISSING_LOCALE_POLICIES as readonly string[]).includes(rawPolicy)
  ) {
    notes.push(
      `An unknown missing-page policy was replaced by ${resolveConfiguredSiteLocales(raw).missingLocalePolicy}.`,
    );
  }
  return notes;
}

function validatePolicy(policy: string | undefined): MissingLocalePolicy | undefined {
  if (policy === undefined) return undefined;
  if (!MISSING_LOCALE_POLICIES.includes(policy as MissingLocalePolicy)) {
    throw new ValidationError(
      "missingLocalePolicy",
      "missingLocalePolicy must be 'redirect' or 'not_found'",
    );
  }
  return policy as MissingLocalePolicy;
}

/**
 * Validate a site-locale list for a write.
 *
 * New choices must be supported site locales; a tag that is already stored keeps working (P2: old
 * rows stay readable and keepable, no backfill). Returns canonical unique tags in input order.
 */
function validateLocaleList(
  values: readonly string[],
  storedCanonical: readonly string[],
): string[] {
  const parsed = parseLocaleList(values);
  if (parsed.invalid.length > 0) {
    throw new ValidationError(
      "locales",
      `invalid locale(s): ${parsed.invalid.map((value) => `'${value}'`).join(", ")}`,
    );
  }
  if (parsed.locales.length === 0) {
    throw new ValidationError("locales", "at least one locale is required");
  }
  for (const locale of parsed.locales) {
    if (!isSupportedSiteLocale(locale) && !storedCanonical.includes(locale)) {
      throw new ValidationError(
        "locales",
        `locale '${locale}' is not a supported site language; choose a supported site locale`,
      );
    }
  }
  return parsed.locales;
}

function validateInitialSet(
  input: SiteLocaleInitializeInput,
  storedCanonical: readonly string[],
  storedPolicy: MissingLocalePolicy,
): { locales: string[]; defaultLocale: string; missingLocalePolicy: MissingLocalePolicy } {
  const defaultLocale = canonicalSiteLocale(input.defaultLocale);
  if (!defaultLocale) {
    throw new ValidationError(
      "defaultLocale",
      "choose a supported site default language to initialize this site",
    );
  }
  const missingLocalePolicy = validatePolicy(input.missingLocalePolicy);
  let locales: string[];
  if (input.locales !== undefined) {
    locales = validateLocaleList(input.locales, storedCanonical);
    if (!locales.includes(defaultLocale)) {
      throw new ValidationError(
        "locales",
        "the default locale must be included in the enabled locales",
      );
    }
  } else {
    // Provisioning/seed path: keep any stored locales and add the explicit default.
    locales = [...storedCanonical];
    if (!locales.includes(defaultLocale)) locales.push(defaultLocale);
  }
  return {
    locales,
    defaultLocale,
    // A stored policy is the tenant's own choice (e.g. `redirect`): initial-set writes the missing
    // default, not a policy reset. Only an explicit input overrides it.
    missingLocalePolicy: missingLocalePolicy ?? storedPolicy,
  };
}

function validateConfiguredUpdate(
  input: SiteLocaleSettingsUpdate,
  currentDefaultLocale: string,
  storedCanonical: readonly string[],
): { locales: string[]; missingLocalePolicy?: MissingLocalePolicy } {
  const locales = validateLocaleList(input.locales, storedCanonical);
  if (!locales.includes(currentDefaultLocale)) {
    throw new ValidationError(
      "locales",
      "the default locale cannot be removed — change the default through the guided migration first",
    );
  }
  const missingLocalePolicy = validatePolicy(input.missingLocalePolicy);
  return {
    locales,
    ...(missingLocalePolicy !== undefined ? { missingLocalePolicy } : {}),
  };
}

function digestOf(
  config: SiteLocaleConfig,
  targetDefaultLocale: string,
  rows: readonly RouteRow[],
): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        currentDefaultLocale: config.defaultLocale,
        targetDefaultLocale,
        locales: config.locales,
        missingLocalePolicy: config.missingLocalePolicy,
        routes: [...rows]
          .sort((left, right) => left.id.localeCompare(right.id))
          .map((row) => [
            row.id,
            row.updatedAt.toISOString(),
            row.status,
            row.environment,
            routeLocale(row),
            routePath(row),
          ]),
      }),
    )
    .digest("hex");
}

export function createSiteLocaleSettingsService(
  storage: Pick<RouteDocumentStore, "listRouteRows">,
  settings: TenantSettingsService,
  options: {
    countPublishedContentByLocale?: (orgId: string, locale: string) => Promise<number>;
    /**
     * Claims/repairs an absent slug through the site-domain chain (audit + edge purge + directory
     * match/sync). Without it any slug write through this service is refused (503): the locale path
     * must not become a second, unaudited slug writer.
     */
    claimSlug?: SiteSlugClaimer;
  } = {},
): SiteLocaleSettingsService {
  function requireSlugClaimer(): SiteSlugClaimer {
    if (!options.claimSlug) {
      throw new ServiceUnavailableError(
        "site slug claims are not configured; the site-domain service is required to claim a slug",
      );
    }
    return options.claimSlug;
  }

  async function dtoFromSaved(orgId: string, saved: TenantSettingsView) {
    return toDto(orgId, resolveConfiguredSiteLocales(saved), localeConfigRepairNotes(saved));
  }

  async function readFresh(orgId: string) {
    const read = settings.getFresh ?? settings.get;
    return read(orgId);
  }

  async function allRouteRows(orgId: string): Promise<RouteRow[]> {
    const rows: RouteRow[] = [];
    let position: readonly [string, string] | null = null;
    for (;;) {
      const page = await storage.listRouteRows(
        orgId,
        { q: null, status: null, layoutRef: null, locale: null },
        { limit: ROUTE_PAGE_SIZE, position },
      );
      const batch = page.slice(0, ROUTE_PAGE_SIZE);
      rows.push(...batch);
      if (page.length <= ROUTE_PAGE_SIZE) break;
      const last = batch.at(-1);
      if (!last) break;
      position = [last.cursorUpdatedAt, last.id];
    }
    return rows;
  }

  async function localeUsage(
    orgId: string,
    locales: readonly string[],
  ): Promise<Record<string, SiteLocaleUsage>> {
    const routeCounts = new Map<string, number>();
    const rows = (await allRouteRows(orgId)).filter(
      (row) => row.status === "published" && row.environment === "live",
    );
    for (const row of rows) {
      const locale = routeLocale(row);
      if (locale) routeCounts.set(locale, (routeCounts.get(locale) ?? 0) + 1);
    }
    const entries = await Promise.all(
      locales.map(async (locale) => {
        const contentEntries = options.countPublishedContentByLocale
          ? await options.countPublishedContentByLocale(orgId, locale)
          : 0;
        return [locale, { routes: routeCounts.get(locale) ?? 0, contentEntries }] as const;
      }),
    );
    return Object.fromEntries(entries);
  }

  async function toDto(
    orgId: string,
    config: {
      locales: string[];
      defaultLocale: string | null;
      missingLocalePolicy: MissingLocalePolicy;
    },
    repairNotes: string[] = [],
  ): Promise<SiteLocaleSettingsDto> {
    return {
      locales: config.locales,
      defaultLocale: config.defaultLocale,
      missingLocalePolicy: config.missingLocalePolicy,
      usage: await localeUsage(orgId, config.locales),
      ...(repairNotes.length > 0 ? { repairNotes } : {}),
    };
  }

  async function readCurrent(orgId: string): Promise<SiteLocaleSettingsDto> {
    const value = await settings.get(orgId);
    return toDto(orgId, resolveConfiguredSiteLocales(value), localeConfigRepairNotes(value));
  }

  async function upsertConfiguration(
    orgId: string,
    next: {
      locales: string[];
      defaultLocale: string;
      missingLocalePolicy: SiteLocaleSettingsDto["missingLocalePolicy"];
    },
  ): Promise<SiteLocaleSettingsDto> {
    const saved = await settings.upsert(orgId, {
      locales: next.locales,
      defaultLocale: next.defaultLocale,
      missingLocalePolicy: next.missingLocalePolicy,
    });
    const config = resolveConfiguredSiteLocales(saved);
    return toDto(orgId, config);
  }

  /** The shared prefix-conflict check: default-locale route paths may not collide with an enabled locale prefix. */
  async function prefixConflicts(orgId: string, defaultLocale: string, enabled: readonly string[]) {
    const rows = (await allRouteRows(orgId)).filter(isLivePublicCandidate);
    return rows.flatMap((row) => {
      if (canonicalLocaleTag(String(row.data.locale)) !== defaultLocale) return [];
      const path = routePath(row);
      if (!path) return [];
      const conflict = enabled.find((locale) => pathConflictsWithLocalePrefix(path, locale));
      return conflict
        ? [
            {
              routeId: row.id,
              path,
              locale: String(row.data.locale),
              prefix: localeUrlPrefix(conflict),
            },
          ]
        : [];
    });
  }

  async function buildPreview(
    orgId: string,
    targetDefaultLocaleInput: string,
  ): Promise<SiteLocaleMigrationPreviewDto> {
    const current = await readFresh(orgId);
    const configured = resolveConfiguredSiteLocales(current);
    if (!configured.defaultLocale) {
      throw new ValidationError(
        "defaultLocale",
        "no default locale is configured yet; initialize the site default before changing it",
      );
    }
    const config: SiteLocaleConfig = {
      locales: configured.locales,
      defaultLocale: configured.defaultLocale,
      missingLocalePolicy: configured.missingLocalePolicy,
    };
    const targetDefaultLocale = canonicalSiteLocale(targetDefaultLocaleInput);
    if (!targetDefaultLocale) {
      throw new ValidationError(
        "defaultLocale",
        `'${targetDefaultLocaleInput}' is not a supported site language`,
      );
    }
    if (!config.locales.includes(targetDefaultLocale)) {
      throw new ValidationError(
        "defaultLocale",
        `locale '${targetDefaultLocale}' is not enabled for this tenant`,
      );
    }
    if (targetDefaultLocale === config.defaultLocale) {
      throw new ValidationError(
        "defaultLocale",
        `'${targetDefaultLocale}' is already the default locale`,
      );
    }

    const rows = (await allRouteRows(orgId)).filter(isLivePublicCandidate);
    const relevant = rows.flatMap((row) => {
      const path = routePath(row);
      const locale = routeLocale(row);
      return path && locale ? [{ row, path, locale }] : [];
    });
    const targetPaths = new Set(
      relevant.filter((entry) => entry.locale === targetDefaultLocale).map((entry) => entry.path),
    );

    const allChanges: SiteLocaleMigrationRouteDto[] = [];
    let defaultRoutesPrefixed = 0;
    let targetRoutesPromoted = 0;
    let unprefixedUrlsReplaced = 0;
    let unprefixedUrlsBecomingMissing = 0;

    for (const entry of relevant) {
      const currentUrl = localizedRouteUrl(entry.path, entry.locale, config.defaultLocale);
      const nextUrl = localizedRouteUrl(entry.path, entry.locale, targetDefaultLocale);
      if (entry.locale === config.defaultLocale) {
        defaultRoutesPrefixed += 1;
        if (targetPaths.has(entry.path)) unprefixedUrlsReplaced += 1;
        else unprefixedUrlsBecomingMissing += 1;
      }
      if (entry.locale === targetDefaultLocale) targetRoutesPromoted += 1;
      if (currentUrl !== nextUrl) {
        allChanges.push({
          routeId: entry.row.id,
          path: entry.path,
          locale: entry.locale,
          currentUrl,
          nextUrl,
          change: entry.locale === config.defaultLocale ? "default_prefixed" : "target_promoted",
        });
      }
    }

    const conflicts = relevant
      .filter((entry) => entry.locale === targetDefaultLocale)
      .flatMap((entry) => {
        const owner = localePrefixOwner(entry.path, config.locales);
        if (!owner) return [];
        return [
          {
            routeId: entry.row.id,
            path: entry.path,
            locale: entry.locale,
            reason:
              owner === targetDefaultLocale
                ? `the path starts with the target locale's own prefix '${localeUrlPrefix(owner)}'`
                : `the path starts with the reserved locale prefix '${localeUrlPrefix(owner)}'`,
          },
        ];
      });

    const changes = allChanges
      .sort(
        (left, right) =>
          left.currentUrl.localeCompare(right.currentUrl) ||
          left.locale.localeCompare(right.locale) ||
          left.routeId.localeCompare(right.routeId),
      )
      .slice(0, MAX_PREVIEW_CHANGES);

    return {
      currentDefaultLocale: config.defaultLocale,
      targetDefaultLocale,
      digest: digestOf(config, targetDefaultLocale, rows),
      counts: {
        totalRoutes: relevant.length,
        defaultRoutesPrefixed,
        targetRoutesPromoted,
        routesUnchanged: relevant.length - allChanges.length,
        unprefixedUrlsReplaced,
        unprefixedUrlsBecomingMissing,
        conflicts: conflicts.length,
      },
      changes,
      changesTruncated: allChanges.length > changes.length,
      conflicts,
    };
  }

  return {
    async read(orgId) {
      return readCurrent(orgId);
    },

    async initialize(orgId, input, actor = DEFAULT_ACTOR) {
      const current = await readFresh(orgId);
      const configured = resolveConfiguredSiteLocales(current);
      const currentSlug = storedSlugOf(current);
      const requestedSlug = input.slug !== undefined ? normalizeStoreSlug(input.slug) : undefined;
      // When a slug is supplied (provisioning site-init/retry), always verify/re-converge the tenant's
      // stored slug through the claimer:
      // - absent settings slug → claim the requested value (the claimer requires the directory row to
      //   hold it);
      // - stored slug present → claim the **stored** slug, never the record's older value (never a
      //   rename). The claimer re-purges `slug:<stored>` and refuses a settings/directory desync left
      //   by a failed rename sync, while the legitimate rename case (settings == directory) passes and
      //   stays ready. A stale record slug differing from the stored slug is simply ignored.
      const slugClaim = requestedSlug === undefined ? undefined : (currentSlug ?? requestedSlug);

      // Idempotent and never overwriting: an explicit default already exists, so return it untouched.
      // A missing slug is still claimed through the site-domain chain (provisioning retry / repair).
      if (configured.defaultLocale) {
        if (slugClaim === undefined) {
          return {
            settings: await toDto(orgId, configured, localeConfigRepairNotes(current)),
            initialized: false,
            slug: currentSlug,
          };
        }
        const saved = await requireSlugClaimer()({ orgId, slug: slugClaim, actor });
        return {
          settings: await dtoFromSaved(orgId, saved.settings),
          initialized: false,
          slug: storedSlugOf(saved.settings) ?? slugClaim,
        };
      }

      const next = validateInitialSet(input, configured.locales, configured.missingLocalePolicy);
      if (slugClaim === undefined) {
        return {
          settings: await upsertConfiguration(orgId, next),
          initialized: true,
          slug: currentSlug,
        };
      }
      // One site-domain claim writes the slug + locale fields in a single settings upsert, then
      // audits, purges `slug:<new>` and verifies/syncs the directory projection.
      const saved = await requireSlugClaimer()({
        orgId,
        slug: slugClaim,
        actor,
        patch: {
          locales: next.locales,
          defaultLocale: next.defaultLocale,
          missingLocalePolicy: next.missingLocalePolicy,
        },
      });
      return {
        settings: await dtoFromSaved(orgId, saved.settings),
        initialized: true,
        slug: storedSlugOf(saved.settings) ?? slugClaim,
      };
    },

    async update(orgId, input, actor = DEFAULT_ACTOR) {
      const current = await readFresh(orgId);
      const configured = resolveConfiguredSiteLocales(current);
      const currentSlug = storedSlugOf(current);
      // A slug supplied to the locale endpoint is a claim/repair, never a rename: a different value
      // than the stored slug is refused; an absent slug is claimed only if the directory holds it.
      let requestedSlug: string | undefined;
      if (input.slug !== undefined) {
        requestedSlug = normalizeStoreSlug(input.slug);
        if (currentSlug !== null && requestedSlug !== currentSlug) {
          throw new ValidationError(
            "slug",
            "the site slug is already set; change it through the site-domain endpoint",
          );
        }
      }
      const claim = async (patch: SiteSlugClaimPatch): Promise<SiteLocaleSettingsDto> => {
        const saved = await requireSlugClaimer()({
          orgId,
          slug: requestedSlug as string,
          actor,
          patch,
        });
        return dtoFromSaved(orgId, saved.settings);
      };

      if (!configured.defaultLocale) {
        // Initial set through the locale endpoint: unset-only, exactly like `initialize`.
        if (input.defaultLocale === undefined) {
          throw new ValidationError(
            "defaultLocale",
            "no default locale is configured yet; choose a default locale to initialize this site",
          );
        }
        const next = validateInitialSet(
          {
            defaultLocale: input.defaultLocale,
            locales: input.locales,
            ...(input.missingLocalePolicy !== undefined
              ? { missingLocalePolicy: input.missingLocalePolicy }
              : {}),
          },
          configured.locales,
          configured.missingLocalePolicy,
        );
        const conflicts = await prefixConflicts(orgId, next.defaultLocale, next.locales);
        if (conflicts.length > 0) {
          throw new ConflictError(
            `Cannot enable locale prefix(es): ${conflicts.length} default-locale route path(s) start with a reserved prefix`,
            { conflicts },
          );
        }
        if (requestedSlug !== undefined) {
          return claim({
            locales: next.locales,
            defaultLocale: next.defaultLocale,
            missingLocalePolicy: next.missingLocalePolicy,
          });
        }
        return upsertConfiguration(orgId, next);
      }

      // A configured default only moves through preview/confirm migration. Re-sending the current
      // value is allowed (idempotent); a legacy stored default stays keepable even if unsupported.
      if (input.defaultLocale !== undefined) {
        const rawCanonical = canonicalLocaleTag(input.defaultLocale);
        const requested = canonicalSiteLocale(input.defaultLocale);
        if (rawCanonical !== configured.defaultLocale) {
          if (!requested) {
            throw new ValidationError(
              "defaultLocale",
              "choose a supported site default language; changing the default requires the guided migration",
            );
          }
          throw new ValidationError(
            "defaultLocale",
            "Changing the default locale requires the guided migration endpoint (preview + confirm)",
          );
        }
      }

      const next = validateConfiguredUpdate(input, configured.defaultLocale, configured.locales);
      const conflicts = await prefixConflicts(orgId, configured.defaultLocale, next.locales);
      if (conflicts.length > 0) {
        throw new ConflictError(
          `Cannot enable locale prefix(es): ${conflicts.length} default-locale route path(s) start with a reserved prefix`,
          { conflicts },
        );
      }
      const patch = {
        locales: next.locales,
        defaultLocale: configured.defaultLocale,
        missingLocalePolicy: next.missingLocalePolicy ?? configured.missingLocalePolicy,
      };
      if (requestedSlug !== undefined) return claim(patch);
      return upsertConfiguration(orgId, patch);
    },

    async previewDefaultLocale(orgId, targetDefaultLocale) {
      return buildPreview(orgId, targetDefaultLocale);
    },

    async migrateDefaultLocale(orgId, input: SiteLocaleMigrationRequest) {
      const preview = await buildPreview(orgId, input.defaultLocale);
      if (preview.digest !== input.digest) {
        throw new ConflictError(
          "The locale or route configuration changed after the preview; review the URL changes again",
          { expectedDigest: preview.digest },
        );
      }
      if (preview.conflicts.length > 0) {
        throw new ValidationError(
          "defaultLocale",
          `Cannot change the default locale while ${preview.conflicts.length} route path(s) collide with a locale prefix`,
        );
      }
      const current = await readFresh(orgId);
      const configured = resolveConfiguredSiteLocales(current);
      if (!configured.defaultLocale) {
        throw new ValidationError(
          "defaultLocale",
          "no default locale is configured yet; initialize the site default before changing it",
        );
      }
      return upsertConfiguration(orgId, {
        locales: configured.locales,
        defaultLocale: preview.targetDefaultLocale,
        missingLocalePolicy: configured.missingLocalePolicy,
      });
    },
  };
}
