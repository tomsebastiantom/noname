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
  localePrefixOwner,
  localeUrlPrefix,
  localizedRouteUrl,
  MISSING_LOCALE_POLICIES,
  normalizeLocalizedPath,
  parseLocaleList,
  pathConflictsWithLocalePrefix,
  resolveSiteLocaleConfig,
} from "@noname/documents";
import type {
  RouteDocumentStore,
  SiteLocaleSettingsService,
  TenantSettingsService,
} from "../../../kernel/documents/ports";
import { ConflictError, ValidationError } from "../../../kernel/errors/domain-error";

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

/** Describe every normalization the read-side total function had to perform on a stored row. */
function localeConfigRepairNotes(raw: Awaited<ReturnType<TenantSettingsService["get"]>>): string[] {
  const notes: string[] = [];
  const parsed = parseLocaleList(raw.locales ?? []);
  if (parsed.invalid.length > 0) {
    notes.push(`Invalid locale tag(s) were ignored: ${parsed.invalid.join(", ")}.`);
  }
  const canonicalValid = (raw.locales ?? [])
    .map((locale) => canonicalLocaleTag(locale))
    .filter((locale): locale is string => locale !== null);
  if (canonicalValid.length > new Set(canonicalValid).size) {
    notes.push("Duplicate locale entries were removed.");
  }
  const canonicalDefault = canonicalLocaleTag(raw.defaultLocale);
  if (!canonicalDefault) {
    notes.push(
      `The stored default locale was invalid; ${resolveSiteLocaleConfig(raw).defaultLocale} is used instead.`,
    );
  } else if (!parsed.locales.includes(canonicalDefault)) {
    notes.push(`The default locale ${canonicalDefault} was not enabled and has been added.`);
  }
  const rawPolicy = raw.missingLocalePolicy as string | undefined;
  if (
    rawPolicy !== undefined &&
    !(MISSING_LOCALE_POLICIES as readonly string[]).includes(rawPolicy)
  ) {
    notes.push(
      `An unknown missing-page policy was replaced by ${resolveSiteLocaleConfig(raw).missingLocalePolicy}.`,
    );
  }
  return notes;
}

function validateLocaleUpdate(
  input: SiteLocaleSettingsUpdate,
  currentDefaultLocale: string,
): SiteLocaleSettingsUpdate {
  const parsed = parseLocaleList(input.locales);
  if (parsed.invalid.length > 0) {
    throw new ValidationError(
      "locales",
      `invalid locale(s): ${parsed.invalid.map((value) => `'${value}'`).join(", ")}`,
    );
  }
  if (parsed.locales.length === 0) {
    throw new ValidationError("locales", "at least one locale is required");
  }
  if (!parsed.locales.includes(currentDefaultLocale)) {
    throw new ValidationError(
      "locales",
      "the default locale cannot be removed — change the default through the guided migration first",
    );
  }
  if (
    input.missingLocalePolicy !== undefined &&
    !MISSING_LOCALE_POLICIES.includes(input.missingLocalePolicy)
  ) {
    throw new ValidationError(
      "missingLocalePolicy",
      "missingLocalePolicy must be 'redirect' or 'not_found'",
    );
  }
  return {
    locales: parsed.locales,
    ...(input.missingLocalePolicy !== undefined
      ? { missingLocalePolicy: input.missingLocalePolicy }
      : {}),
  };
}

function digestOf(
  config: ReturnType<typeof resolveSiteLocaleConfig>,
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
  } = {},
): SiteLocaleSettingsService {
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
    config: ReturnType<typeof resolveSiteLocaleConfig>,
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
    return toDto(orgId, resolveSiteLocaleConfig(value), localeConfigRepairNotes(value));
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
    const config = resolveSiteLocaleConfig(saved);
    return toDto(orgId, config);
  }

  async function buildPreview(
    orgId: string,
    targetDefaultLocaleInput: string,
  ): Promise<SiteLocaleMigrationPreviewDto> {
    const current = await readFresh(orgId);
    const config = resolveSiteLocaleConfig(current);
    const targetDefaultLocale = canonicalLocaleTag(targetDefaultLocaleInput);
    if (!targetDefaultLocale) {
      throw new ValidationError(
        "defaultLocale",
        `'${targetDefaultLocaleInput}' is not a valid locale`,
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

    async update(orgId, input) {
      const current = await readFresh(orgId);
      const config = resolveSiteLocaleConfig(current);
      const next = validateLocaleUpdate(input, config.defaultLocale);
      const rows = (await allRouteRows(orgId)).filter(isLivePublicCandidate);
      const conflicts = rows.flatMap((row) => {
        if (canonicalLocaleTag(String(row.data.locale)) !== config.defaultLocale) return [];
        const path = routePath(row);
        if (!path) return [];
        const conflict = next.locales.find((locale) => pathConflictsWithLocalePrefix(path, locale));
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
      if (conflicts.length > 0) {
        throw new ConflictError(
          `Cannot enable locale prefix(es): ${conflicts.length} default-locale route path(s) start with a reserved prefix`,
          { conflicts },
        );
      }
      return upsertConfiguration(orgId, {
        locales: next.locales,
        defaultLocale: config.defaultLocale,
        missingLocalePolicy: next.missingLocalePolicy ?? config.missingLocalePolicy,
      });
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
      const config = resolveSiteLocaleConfig(current);
      return upsertConfiguration(orgId, {
        locales: config.locales,
        defaultLocale: preview.targetDefaultLocale,
        missingLocalePolicy: config.missingLocalePolicy,
      });
    },
  };
}
