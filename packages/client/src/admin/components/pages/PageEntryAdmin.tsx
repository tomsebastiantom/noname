import { useStateValue } from "@json-render/react";
import { localizedRouteUrl } from "@noname/documents";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAdminRouteState } from "../../../auth/admin-access";
import { Alert, AlertDescription } from "../../../components/ui/alert";
import { Badge } from "../../../components/ui/badge";
import { Button } from "../../../components/ui/button";
import { Input } from "../../../components/ui/input";
import { Label } from "../../../components/ui/label";
import { useCursorPager } from "../../../components/use-cursor-pager";
import type { RoutingLocalesLoaded } from "../../../core/actions/site-locales";
import { ADMIN_STATE } from "../../../core/admin-state";
import { useMountAction } from "../../../core/components/MountAction";
import type { ComponentCtx } from "../../../core/components/types";
import { savePreviewSession } from "../../../data/preview-session";
import {
  canonicalizeRouteLocaleInput,
  formatRouteLocaleOption,
  isNewRoutePath,
  listRoutesPage,
  loadRoutingPage,
  normalizeRoutePathInput,
  type RouteListQueryInput,
  type RouteView,
  routeIdFromPath,
  routePreviewHref,
  saveRoutingPage,
} from "../../../data/routing-entries";
import {
  type ContentAdminEntryDto,
  entryLabel,
  getContentEntry,
  getContentType,
  listContentEntriesPage,
  listEnabledContentLocales,
} from "../../../documents/content-entries";
import { type LayoutSummary, listLayoutSummariesPage } from "../../../documents/layout-entries";
import { formatApiError } from "../../../lib/api";
import type { CursorPageFetcher } from "../../../lib/pagination";
import { AdminWriteScope } from "../shared/AdminWriteScope";
import { DataTable } from "../shared/DataTable";

type PageEntryLabels = {
  saveLabel: string;
  savingLabel: string;
  pageSavedMessage: string;
  createLabel: string;
  creatingLabel: string;
  loadingLabel: string;
  forbiddenLabel: string;
  newRouteLinkLabel: string;
  allRoutesLinkLabel: string;
  newPageTitle: string;
  editPageTitle: string;
  previewColumnHeader: string;
  previewLabel: string;
  previewingLabel: string;
  previewHint: string;
  previewFailedMessage: string;
  pageKeyLabel: string;
  pageKeyPlaceholder: string;
  routePathHint: string;
  localeLabel: string;
  localePlaceholder: string;
  layoutRefLabel: string;
  layoutSelectPlaceholder: string;
  layoutSearchLabel: string;
  layoutSearchPlaceholder: string;
  layoutSearchActionLabel: string;
  layoutNoMatchesLabel: string;
  layoutEmptyMessage: string;
  layoutsLinkLabel: string;
  layoutRefHint: string;
  layoutFilterHint: string;
  layoutRequiredError: string;
  contentRefLabel: string;
  contentRefHint: string;
  contentLocaleScopeTemplate: string;
  contentLocaleEmptyTemplate: string;
  contentRefPlaceholder: string;
  noContentOptionLabel: string;
  clearContentLabel: string;
  optionsLoadingLabel: string;
  contentOptionsErrorLabel: string;
  contentSearchLabel: string;
  contentSearchPlaceholder: string;
  searchContentActionLabel: string;
  contentNoMatchesLabel: string;
  contentPreviousLabel: string;
  contentNextLabel: string;
  currentLayoutLabel: string;
  currentContentLabel: string;
  pathRequiredError: string;
  pathInvalidError: string;
  localeRequiredError: string;
  localeInvalidError: string;
  localeHint: string;
  localeLoadErrorLabel: string;
  localeUnavailableLabel: string;
  localeDisabledWarningLabel: string;
  localeDisabledError: string;
  localeDisabledChooseLabel: string;
  localeNoOptionsLabel: string;
  pageNotFoundPrefix: string;
  pageNotFoundSuffix: string;
  statusSeparator: string;
  localeColumnHeader: string;
  publicUrlLabel: string;
  pageKeyColumnHeader: string;
  layoutColumnHeader: string;
  contentRefColumnHeader: string;
  statusColumnHeader: string;
  updatedColumnHeader: string;
  emptyListMessage: string;
  noMatchesMessage: string;
  searchLabel: string;
  searchPlaceholder: string;
  statusFilterLabel: string;
  allStatusesOptionLabel: string;
  layoutFilterLabel: string;
  allLayoutsOptionLabel: string;
  localeFilterLabel: string;
  localeFilterLoadErrorLabel: string;
  allLocalesOptionLabel: string;
  applyFiltersLabel: string;
  clearFiltersLabel: string;
  previousLabel: string;
  nextLabel: string;
  rowsOnThisPageLabel: string;
  retryLabel: string;
};

type PageEntryAdminProps = ComponentCtx<PageEntryLabels>;

const PAGE_SIZE = 25;

/**
 * Open a saved route in the visual editor so its draft layout and content can be reviewed before
 * publishing. The route locale is a signed preview-session axis (not a URL parameter), so it is
 * minted first; the blank tab is opened inside the click gesture so a slow mint cannot make the
 * browser treat the real navigation as a blocked popup.
 */
function useRoutePreview(labels: PageEntryLabels, defaultLocale: string) {
  const [previewingId, setPreviewingId] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const canPreview = Boolean(defaultLocale);

  const openPreview = useCallback(
    async (route: RouteView) => {
      if (!defaultLocale) return;
      setPreviewError(null);
      setPreviewingId(route.id);
      const tab = window.open("about:blank", "_blank");
      if (tab) tab.opener = null;
      try {
        await savePreviewSession({
          environment: "live",
          snapshotId: null,
          audienceKey: null,
          locale: route.data.locale || null,
        });
        const publicPath = localizedRouteUrl(route.data.path, route.data.locale, defaultLocale);
        const href = routePreviewHref(publicPath);
        if (tab) tab.location.href = href;
        else window.location.assign(href);
      } catch (error) {
        tab?.close();
        setPreviewError(formatApiError(error, labels.previewFailedMessage));
      } finally {
        setPreviewingId(null);
      }
    },
    [defaultLocale, labels.previewFailedMessage],
  );

  return { previewingId, previewError, openPreview, canPreview };
}

type ContentOption = { value: string; label: string };

type StatusFilter = "" | "draft" | "published" | "archived";

type LayoutPickerQuery = { q?: string };

/**
 * Searchable, cursor-paged layout picker. The server page is the only transport; Next/Previous
 * follow its factual `nextCursor` so a layout beyond the first page is still selectable. Values
 * already in use (`extraValues`/`value`) stay options even when they are not on the current page.
 */
function LayoutPicker({
  id,
  value,
  onChange,
  labels,
  extraValues = [],
  placeholder,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  labels: PageEntryLabels;
  extraValues?: readonly string[];
  placeholder?: string;
}) {
  const [draft, setDraft] = useState("");
  const [q, setQ] = useState("");
  const query = useMemo<LayoutPickerQuery>(() => (q ? { q } : {}), [q]);
  const fetchPage = useMemo<CursorPageFetcher<LayoutSummary, LayoutPickerQuery>>(
    () =>
      ({ query: pageQuery, cursor, limit, signal }) =>
        listLayoutSummariesPage(
          {
            status: "published",
            ...(pageQuery.q ? { q: pageQuery.q } : {}),
            ...(limit !== undefined ? { limit } : {}),
            ...(cursor !== null ? { cursor } : {}),
          },
          { signal },
        ),
    [],
  );
  const { pager, state } = useCursorPager<LayoutSummary, LayoutPickerQuery>({
    query,
    limit: 25,
    fetchPage,
  });
  const options = useMemo(() => {
    const names = new Set(state.items.map((layout) => layout.templateName));
    for (const extra of extraValues) if (extra) names.add(extra);
    if (value) names.add(value);
    return [...names].sort((left, right) => left.localeCompare(right));
  }, [state.items, extraValues, value]);
  const search = () => {
    const next = draft.trim();
    if (next === q) {
      void pager.loadFirst();
      return;
    }
    setQ(next);
  };
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className="flex min-w-0 flex-wrap gap-2">
        <Input
          id={`${id}-search`}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          placeholder={labels.layoutSearchPlaceholder}
          aria-label={labels.layoutSearchLabel}
          className="h-9 min-w-0 flex-1 basis-40"
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              search();
            }
          }}
        />
        <Button type="button" variant="outline" size="sm" className="shrink-0" onClick={search}>
          {labels.layoutSearchActionLabel}
        </Button>
      </div>
      <select
        id={id}
        className="h-9 w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        <option value="">{placeholder ?? labels.layoutSelectPlaceholder}</option>
        {options.map((name) => (
          <option key={name} value={name}>
            {name}
          </option>
        ))}
      </select>
      {state.previousCursors.length > 0 || state.nextCursor !== null ? (
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={state.loading || state.previousCursors.length === 0}
            onClick={() => void pager.previous()}
          >
            {labels.contentPreviousLabel}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={state.loading || state.nextCursor === null}
            onClick={() => void pager.next()}
          >
            {labels.contentNextLabel}
          </Button>
        </div>
      ) : null}
      {state.loading ? (
        <p className="text-xs text-muted-foreground">{labels.optionsLoadingLabel}</p>
      ) : null}
      {state.error ? (
        <p className="text-xs text-muted-foreground">{labels.contentOptionsErrorLabel}</p>
      ) : null}
      {!state.loading && options.length === 0 && q ? (
        <p className="text-xs text-muted-foreground">{labels.layoutNoMatchesLabel}</p>
      ) : null}
      {!state.loading && !state.error && options.length === 0 && !q ? (
        <p className="text-xs text-muted-foreground">{labels.layoutEmptyMessage}</p>
      ) : null}
      {!state.loading && options.length === 0 ? (
        <a
          href="/admin/layout"
          className="text-xs text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {labels.layoutsLinkLabel}
        </a>
      ) : null}
    </div>
  );
}

function formatUpdated(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

function contentOptionFromDto(entry: { id: string; type: string; label: string }): ContentOption {
  return { value: `${entry.type}:${entry.id}`, label: `${entry.label} · ${entry.type}` };
}

async function resolveCurrentContentOption(
  contentRef: string,
  locale: string,
): Promise<ContentOption | null> {
  const separator = contentRef.indexOf(":");
  if (separator <= 0 || separator === contentRef.length - 1) return null;
  const type = contentRef.slice(0, separator);
  const id = contentRef.slice(separator + 1);
  try {
    const [entry, typeSummary] = await Promise.all([
      getContentEntry(type, id),
      getContentType(type),
    ]);
    if (!entry) return null;
    const label = typeSummary ? entryLabel(entry, typeSummary.schema, locale) : entry.key;
    return { value: contentRef, label: `${label} · ${type}` };
  } catch {
    return null;
  }
}

function RoutesList({ labels }: { labels: PageEntryLabels }) {
  const [qDraft, setQDraft] = useState("");
  const [statusDraft, setStatusDraft] = useState<StatusFilter>("");
  const [layoutDraft, setLayoutDraft] = useState("");
  const [localeDraft, setLocaleDraft] = useState("");
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<StatusFilter>("");
  const [layoutRef, setLayoutRef] = useState("");
  const [locale, setLocale] = useState("");
  useMountAction("loadRoutingLocales");
  const routingLocales = useStateValue(ADMIN_STATE.routingLocales.loaded) as
    | RoutingLocalesLoaded
    | null
    | undefined;
  const routingLocalesError = useStateValue(ADMIN_STATE.routingLocales.error) as
    | string
    | null
    | undefined;
  const locales = useMemo(() => routingLocales?.locales ?? [], [routingLocales]);
  const defaultLocale = routingLocales?.defaultLocale ?? "";

  const query = useMemo<RouteListQueryInput>(
    () => ({
      ...(q ? { q } : {}),
      ...(status ? { status } : {}),
      ...(layoutRef ? { layoutRef } : {}),
      ...(locale ? { locale } : {}),
    }),
    [q, status, layoutRef, locale],
  );

  const fetchPage = useMemo<CursorPageFetcher<RouteView, RouteListQueryInput>>(
    () =>
      ({ query: pageQuery, cursor, limit, signal }) =>
        listRoutesPage(
          {
            ...pageQuery,
            ...(limit !== undefined ? { limit } : {}),
            ...(cursor !== null ? { cursor } : {}),
          },
          { signal },
        ),
    [],
  );

  const { pager, state } = useCursorPager<RouteView, RouteListQueryInput>({
    query,
    limit: PAGE_SIZE,
    fetchPage,
  });

  const preview = useRoutePreview(labels, defaultLocale);
  const hasFilters = Boolean(q || status || layoutRef || locale);
  const errorText = state.error !== null ? formatApiError(state.error) : null;

  function applyFilters() {
    const nextQ = qDraft.trim();
    const nextStatus = statusDraft;
    const nextLayout = layoutDraft.trim();
    const nextLocale = localeDraft.trim();
    if (nextQ === q && nextStatus === status && nextLayout === layoutRef && nextLocale === locale) {
      void pager.loadFirst();
      return;
    }
    setQ(nextQ);
    setStatus(nextStatus);
    setLayoutRef(nextLayout);
    setLocale(nextLocale);
  }

  function clearFilters() {
    setQDraft("");
    setStatusDraft("");
    setLayoutDraft("");
    setLocaleDraft("");
    if (!q && !status && !layoutRef && !locale) {
      void pager.loadFirst();
      return;
    }
    setQ("");
    setStatus("");
    setLayoutRef("");
    setLocale("");
  }

  // Every layout used by a visible row stays selectable even before/after options load.
  const visibleLayoutValues = useMemo(() => {
    const names = new Set(state.items.map((row) => row.data.layoutRef));
    if (layoutRef) names.add(layoutRef);
    return [...names];
  }, [state.items, layoutRef]);

  return (
    <section className="w-full space-y-4">
      <div className="flex w-full justify-end">
        <a
          href="/admin/routes/new"
          className="inline-flex h-9 shrink-0 items-center rounded-md border border-input px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 hover:bg-muted/40"
        >
          {labels.newRouteLinkLabel}
        </a>
      </div>
      <form
        className="flex w-full min-w-0 flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          applyFilters();
        }}
      >
        <div className="grid min-w-0 grid-cols-1 gap-4 xl:grid-cols-4">
          <div className="flex min-w-0 flex-col gap-1.5">
            <Label htmlFor="routes-search">{labels.searchLabel}</Label>
            <Input
              id="routes-search"
              value={qDraft}
              onChange={(event) => setQDraft(event.target.value)}
              placeholder={labels.searchPlaceholder}
              className="h-9"
            />
          </div>
          <div className="flex min-w-0 flex-col gap-1.5">
            <Label htmlFor="routes-status-filter">{labels.statusFilterLabel}</Label>
            <select
              id="routes-status-filter"
              className="h-9 w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
              value={statusDraft}
              onChange={(event) => setStatusDraft(event.target.value as StatusFilter)}
            >
              <option value="">{labels.allStatusesOptionLabel}</option>
              <option value="draft">draft</option>
              <option value="published">published</option>
              <option value="archived">archived</option>
            </select>
          </div>
          <div className="flex min-w-0 flex-col gap-1.5">
            <Label htmlFor="routes-layout-filter">{labels.layoutFilterLabel}</Label>
            <LayoutPicker
              id="routes-layout-filter"
              value={layoutDraft}
              onChange={setLayoutDraft}
              labels={labels}
              extraValues={visibleLayoutValues}
              placeholder={labels.allLayoutsOptionLabel}
            />
            <p className="text-xs text-muted-foreground">{labels.layoutFilterHint}</p>
          </div>
          <div className="flex min-w-0 flex-col gap-1.5">
            <Label htmlFor="routes-locale-filter">{labels.localeFilterLabel}</Label>
            <select
              id="routes-locale-filter"
              className="h-9 w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
              value={localeDraft}
              disabled={Boolean(routingLocalesError)}
              onChange={(event) => setLocaleDraft(event.target.value)}
            >
              <option value="">{labels.allLocalesOptionLabel}</option>
              {locales.map((candidate) => (
                <option key={candidate} value={candidate}>
                  {formatRouteLocaleOption(candidate)}
                </option>
              ))}
            </select>
            {routingLocalesError ? (
              <p role="status" className="text-xs text-destructive">
                {labels.localeFilterLoadErrorLabel}
              </p>
            ) : null}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" variant="outline" size="sm">
            {labels.applyFiltersLabel}
          </Button>
          <Button type="button" variant="outline" size="sm" onClick={clearFilters}>
            {labels.clearFiltersLabel}
          </Button>
        </div>
      </form>

      {errorText ? (
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center gap-2">
            <span>{errorText}</span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void pager.loadFirst()}
            >
              {labels.retryLabel}
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      {preview.previewError ? (
        <Alert variant="destructive">
          <AlertDescription>{preview.previewError}</AlertDescription>
        </Alert>
      ) : null}

      {state.loading && state.items.length === 0 ? (
        <p className="text-sm text-muted-foreground">{labels.loadingLabel}</p>
      ) : null}

      {!state.loading && !errorText && state.items.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {hasFilters ? labels.noMatchesMessage : labels.emptyListMessage}
        </p>
      ) : null}

      {state.items.length > 0 ? (
        <DataTable
          rows={[...state.items]}
          rowKey={(row) => row.id}
          onRowClick={(row) => {
            window.location.href = `/admin/routes/${encodeURIComponent(row.id)}`;
          }}
          columns={[
            {
              key: "path",
              header: labels.pageKeyColumnHeader,
              cell: (row) => <span className="font-medium">{row.data.path}</span>,
            },
            {
              key: "locale",
              header: labels.localeColumnHeader,
              cell: (row) => row.data.locale,
            },
            {
              key: "layout",
              header: labels.layoutColumnHeader,
              cell: (row) => row.data.layoutRef || "—",
            },
            {
              key: "content",
              header: labels.contentRefColumnHeader,
              cell: (row) => row.data.contentRef || "—",
            },
            {
              key: "status",
              header: labels.statusColumnHeader,
              cell: (row) => (
                <Badge variant={row.status === "published" ? "success" : "muted"}>
                  {row.status}
                </Badge>
              ),
            },
            {
              key: "preview",
              header: labels.previewColumnHeader,
              cell: (row) => (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  title={labels.previewHint}
                  disabled={!preview.canPreview || preview.previewingId === row.id}
                  aria-busy={preview.previewingId === row.id ? true : undefined}
                  onClick={(event) => {
                    event.stopPropagation();
                    void preview.openPreview(row);
                  }}
                  onKeyDown={(event) => event.stopPropagation()}
                >
                  {preview.previewingId === row.id ? labels.previewingLabel : labels.previewLabel}
                </Button>
              ),
            },
            {
              key: "updated",
              header: labels.updatedColumnHeader,
              cell: (row) => formatUpdated(row.updatedAt),
            },
          ]}
        />
      ) : null}

      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="button"
          variant="outline"
          disabled={state.loading || state.previousCursors.length === 0}
          onClick={() => void pager.previous()}
        >
          {labels.previousLabel}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={state.loading || state.nextCursor === null}
          onClick={() => void pager.next()}
        >
          {labels.nextLabel}
        </Button>
        <span className="text-sm text-muted-foreground">
          {state.items.length} {labels.rowsOnThisPageLabel}
        </span>
      </div>
    </section>
  );
}

function RouteEditor({
  labels,
  routeId,
  isNew,
}: {
  labels: PageEntryLabels;
  routeId: string;
  isNew: boolean;
}) {
  const [route, setRoute] = useState<RouteView | null>(null);
  const [loadingRoute, setLoadingRoute] = useState(!isNew);
  const [notFound, setNotFound] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [path, setPath] = useState("");
  const [locale, setLocale] = useState("");
  const [defaultLocale, setDefaultLocale] = useState("");
  const [layoutRef, setLayoutRef] = useState("");
  const [contentRef, setContentRef] = useState("");

  const [pathError, setPathError] = useState<string | null>(null);
  const [localeError, setLocaleError] = useState<string | null>(null);
  const [layoutError, setLayoutError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const preview = useRoutePreview(labels, defaultLocale);

  const [contentQueryDraft, setContentQueryDraft] = useState("");
  const [contentQuery, setContentQuery] = useState("");
  const [selectedContentOption, setSelectedContentOption] = useState<ContentOption | null>(null);
  const [enabledLocales, setEnabledLocales] = useState<string[] | null>(null);
  const [localeLoadError, setLocaleLoadError] = useState<string | null>(null);
  const localeTouchedRef = useRef(false);

  // Load one route when editing; `/admin/routes/new` starts with empty fields.
  useEffect(() => {
    if (isNew || !routeId) {
      setRoute(null);
      setLoadingRoute(false);
      return;
    }
    let cancelled = false;
    setLoadingRoute(true);
    setLoadError(null);
    setNotFound(false);
    void loadRoutingPage(routeId)
      .then((row) => {
        if (cancelled) return;
        if (!row) {
          setNotFound(true);
          setRoute(null);
          return;
        }
        setRoute(row);
        setPath(row.data.path);
        setLocale(row.data.locale);
        setLayoutRef(row.data.layoutRef);
        setContentRef(row.data.contentRef ?? "");
      })
      .catch((error) => {
        if (!cancelled) setLoadError(formatApiError(error));
      })
      .finally(() => {
        if (!cancelled) setLoadingRoute(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isNew, routeId]);

  // The tenant's enabled locales are the allowed dropdown values. A saved route's own locale is
  // kept separately (see localeOptions) so tightening settings never silently rewrites an edit.
  useEffect(() => {
    let cancelled = false;
    setLocaleLoadError(null);
    void listEnabledContentLocales()
      .then(({ locales, defaultLocale }) => {
        if (cancelled) return;
        const canonical = [
          ...new Set(
            locales
              .map((candidate) => canonicalizeRouteLocaleInput(candidate))
              .filter((result): result is { ok: true; locale: string } => result.ok)
              .map((result) => result.locale),
          ),
        ];
        setEnabledLocales(canonical);
        const canonicalDefault = canonicalizeRouteLocaleInput(defaultLocale);
        setDefaultLocale(
          canonicalDefault.ok && canonical.includes(canonicalDefault.locale)
            ? canonicalDefault.locale
            : (canonical[0] ?? ""),
        );
        if (isNew && !localeTouchedRef.current) {
          setLocale(
            canonicalDefault.ok && canonical.includes(canonicalDefault.locale)
              ? canonicalDefault.locale
              : (canonical[0] ?? ""),
          );
        }
      })
      .catch((error) => {
        if (cancelled) return;
        setEnabledLocales([]);
        setDefaultLocale("");
        if (isNew && !localeTouchedRef.current) setLocale("");
        setLocaleLoadError(formatApiError(error));
      });
    return () => {
      cancelled = true;
    };
  }, [isNew]);

  // The target row keys the content picker (and its selection) for an existing route.
  const optionsKey = isNew ? "new" : (route?.id ?? "");
  const currentLayout = route?.data.layoutRef ?? null;

  const currentContentRef = route?.data.contentRef ?? null;

  // Content options are a searchable server picker driven by the shared CursorPager: query changes
  // reset to page one, Next/Previous commit history only after a successful response, and a failed
  // navigation keeps the visible options with the error.
  type RouteContentQuery = { routeKey: string; locale?: string; q?: string };
  const contentLocale = locale || defaultLocale;
  const contentPagerQuery = useMemo<RouteContentQuery>(
    () => ({
      routeKey: optionsKey,
      ...(contentLocale ? { locale: contentLocale } : {}),
      ...(contentQuery ? { q: contentQuery } : {}),
    }),
    [contentLocale, optionsKey, contentQuery],
  );
  const contentFetchPage = useMemo<CursorPageFetcher<ContentAdminEntryDto, RouteContentQuery>>(
    () =>
      ({ query: pageQuery, cursor, limit, signal }) =>
        pageQuery.routeKey
          ? listContentEntriesPage(
              {
                limit: limit ?? 25,
                ...(pageQuery.locale ? { locale: pageQuery.locale } : {}),
                ...(pageQuery.q ? { q: pageQuery.q } : {}),
                ...(cursor !== null ? { cursor } : {}),
              },
              { signal },
            )
          : Promise.resolve({ items: [], nextCursor: null }),
    [],
  );
  const { pager: contentPager, state: contentState } = useCursorPager<
    ContentAdminEntryDto,
    RouteContentQuery
  >({
    query: contentPagerQuery,
    limit: 25,
    fetchPage: contentFetchPage,
  });
  const contentOptionsLoading = contentState.loading;
  const contentOptionsError = contentState.error ? formatApiError(contentState.error) : null;

  useEffect(() => {
    if (!currentContentRef) {
      setSelectedContentOption(null);
      return;
    }
    let cancelled = false;
    void resolveCurrentContentOption(currentContentRef, locale || defaultLocale || "en-US").then(
      (option) => {
        if (!cancelled) setSelectedContentOption(option);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [currentContentRef, defaultLocale, locale]);

  const contentOptions = useMemo<ContentOption[]>(() => {
    const options = contentState.items.map((entry) => contentOptionFromDto(entry));
    if (
      selectedContentOption &&
      !options.some((option) => option.value === selectedContentOption.value)
    ) {
      return [selectedContentOption, ...options];
    }
    return options;
  }, [contentState.items, selectedContentOption]);

  const localeOptions = useMemo(() => {
    const enabled = enabledLocales ?? [];
    // When the enabled list could not be loaded, the existing locale is the only safe option.
    return localeLoadError && locale && !enabled.includes(locale) ? [...enabled, locale] : enabled;
  }, [enabledLocales, locale, localeLoadError]);
  const currentLocaleDisabled =
    enabledLocales !== null &&
    !localeLoadError &&
    Boolean(locale) &&
    !localeOptions.includes(locale);
  const normalizedPublicPath = normalizeRoutePathInput(path);
  const publicUrl =
    normalizedPublicPath && locale
      ? localizedRouteUrl(normalizedPublicPath, locale, defaultLocale || locale)
      : "";

  function searchContent() {
    const next = contentQueryDraft.trim();
    if (next === contentQuery) {
      void contentPager.loadFirst();
      return;
    }
    setContentQuery(next);
  }

  const selectedLayoutLabel = layoutRef;
  const selectedContentLabel =
    contentOptions.find((option) => option.value === contentRef)?.label ||
    contentRef ||
    labels.noContentOptionLabel;

  async function handleSave() {
    setSaveError(null);
    setSuccess(null);
    setPathError(null);
    setLocaleError(null);
    setLayoutError(null);

    const normalizedPath = normalizeRoutePathInput(path);
    const localeResult = canonicalizeRouteLocaleInput(locale);
    const noEnabledLocales = localeOptions.length === 0;
    let invalid = false;
    if (!normalizedPath) {
      setPathError(path.trim() ? labels.pathInvalidError : labels.pathRequiredError);
      invalid = true;
    }
    if (noEnabledLocales) {
      setLocaleError(labels.localeUnavailableLabel);
      invalid = true;
    } else if (!localeResult.ok) {
      setLocaleError(
        localeResult.reason === "required" ? labels.localeRequiredError : labels.localeInvalidError,
      );
      invalid = true;
    } else if (
      enabledLocales !== null &&
      !localeLoadError &&
      !localeOptions.includes(localeResult.locale)
    ) {
      setLocaleError(labels.localeDisabledError);
      invalid = true;
    }
    if (!layoutRef) {
      setLayoutError(labels.layoutRequiredError);
      invalid = true;
    }
    if (invalid || !normalizedPath || noEnabledLocales || !localeResult.ok) return;

    setPending(true);
    try {
      const saved = await saveRoutingPage({
        ...(route ? { id: route.id } : {}),
        path: normalizedPath,
        locale: localeResult.locale,
        layoutRef,
        contentRef: contentRef || null,
      });
      if (!route) {
        window.location.href = `/admin/routes/${encodeURIComponent(saved.id)}`;
        return;
      }
      setRoute(saved);
      setPath(saved.data.path);
      setLocale(saved.data.locale);
      setLayoutRef(saved.data.layoutRef);
      setContentRef(saved.data.contentRef ?? "");
      setSuccess(labels.pageSavedMessage);
    } catch (error) {
      setSaveError(formatApiError(error));
    } finally {
      setPending(false);
    }
  }

  if (loadingRoute) {
    return <p className="text-sm text-muted-foreground">{labels.loadingLabel}</p>;
  }

  if (!isNew && notFound) {
    return (
      <section className="w-full space-y-4">
        <p className="text-sm text-muted-foreground">
          {labels.pageNotFoundPrefix} <span className="font-mono">{routeId}</span>{" "}
          {labels.pageNotFoundSuffix}
        </p>
        <a href="/admin/routes" className="text-sm text-primary hover:underline">
          {labels.allRoutesLinkLabel}
        </a>
      </section>
    );
  }

  if (!isNew && !route) {
    return (
      <section className="w-full space-y-4">
        {loadError ? (
          <Alert variant="destructive">
            <AlertDescription>{loadError}</AlertDescription>
          </Alert>
        ) : null}
        <a href="/admin/routes" className="text-sm text-primary hover:underline">
          {labels.allRoutesLinkLabel}
        </a>
      </section>
    );
  }

  return (
    <section className="w-full space-y-4">
      <a href="/admin/routes" className="text-sm text-muted-foreground hover:text-foreground">
        {labels.allRoutesLinkLabel}
      </a>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h2 className="text-base font-semibold">
            {isNew ? labels.newPageTitle : labels.editPageTitle}
          </h2>
          {route ? (
            <p className="text-xs text-muted-foreground">
              <span className="font-mono">{route.data.path}</span>{" "}
              <span className="font-mono">{route.data.locale}</span>
              {route.status ? `${labels.statusSeparator}${route.status}` : ""}
            </p>
          ) : null}
        </div>
        {route ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            title={labels.previewHint}
            disabled={!preview.canPreview || preview.previewingId !== null}
            aria-busy={preview.previewingId !== null ? true : undefined}
            onClick={() => void preview.openPreview(route)}
          >
            {preview.previewingId !== null ? labels.previewingLabel : labels.previewLabel}
          </Button>
        ) : null}
      </div>

      {loadError ? (
        <Alert variant="destructive">
          <AlertDescription>{loadError}</AlertDescription>
        </Alert>
      ) : null}
      {saveError ? (
        <Alert variant="destructive">
          <AlertDescription>{saveError}</AlertDescription>
        </Alert>
      ) : null}
      {preview.previewError ? (
        <Alert variant="destructive">
          <AlertDescription>{preview.previewError}</AlertDescription>
        </Alert>
      ) : null}
      {success ? (
        <Alert>
          <AlertDescription>{success}</AlertDescription>
        </Alert>
      ) : null}

      <form
        onSubmit={(event) => {
          event.preventDefault();
          void handleSave();
        }}
        className="w-full space-y-5"
      >
        <div className="grid gap-4 md:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="route-path">{labels.pageKeyLabel}</Label>
            <Input
              id="route-path"
              value={path}
              onChange={(event) => setPath(event.target.value)}
              placeholder={labels.pageKeyPlaceholder}
              aria-invalid={pathError ? true : undefined}
              required
            />
            <p className="text-xs text-muted-foreground">{labels.routePathHint}</p>
            {pathError ? <p className="text-xs text-destructive">{pathError}</p> : null}
          </div>
          <div className="flex min-w-0 flex-col gap-1.5">
            {localeOptions.length === 1 && !currentLocaleDisabled ? (
              <span className="text-sm font-medium leading-none">{labels.localeLabel}</span>
            ) : (
              <Label htmlFor="route-locale">{labels.localeLabel}</Label>
            )}
            {currentLocaleDisabled ? (
              <p role="status" className="text-xs text-destructive">
                <span className="font-mono">{formatRouteLocaleOption(locale)}</span>{" "}
                {labels.localeDisabledWarningLabel}
              </p>
            ) : null}
            {localeOptions.length === 0 ? (
              <select
                id="route-locale"
                value=""
                disabled
                aria-invalid={true}
                aria-describedby="route-locale-hint"
                className="h-9 w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm disabled:cursor-not-allowed disabled:opacity-60"
              >
                <option value="">{labels.localeNoOptionsLabel}</option>
              </select>
            ) : localeOptions.length === 1 && !currentLocaleDisabled ? (
              <p
                id="route-locale"
                className="flex h-9 w-full min-w-0 items-center rounded-md border border-input bg-muted/30 px-3 text-sm"
              >
                {formatRouteLocaleOption(locale || localeOptions[0] || "")}
              </p>
            ) : (
              <select
                id="route-locale"
                value={currentLocaleDisabled ? "" : locale}
                onChange={(event) => {
                  localeTouchedRef.current = true;
                  setLocale(event.target.value);
                }}
                aria-invalid={localeError ? true : undefined}
                aria-describedby="route-locale-hint"
                className="h-9 w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
              >
                {currentLocaleDisabled ? (
                  <option value="">{labels.localeDisabledChooseLabel}</option>
                ) : null}
                {localeOptions.map((candidate) => (
                  <option key={candidate} value={candidate}>
                    {formatRouteLocaleOption(candidate)}
                  </option>
                ))}
              </select>
            )}
            {localeOptions.length === 0 ? (
              <p role="alert" className="text-xs text-destructive">
                {labels.localeUnavailableLabel}
              </p>
            ) : null}
            {localeLoadError ? (
              <p role="status" className="text-xs text-destructive">
                {labels.localeLoadErrorLabel}
              </p>
            ) : null}
            <p id="route-locale-hint" className="text-xs text-muted-foreground">
              {labels.localeHint}
            </p>
            {localeError && localeError !== labels.localeUnavailableLabel ? (
              <p className="text-xs text-destructive">{localeError}</p>
            ) : null}
          </div>
        </div>

        <p className="text-sm">
          {labels.publicUrlLabel} <span className="font-mono">{publicUrl || "—"}</span>
        </p>

        <div className="grid gap-4 md:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="layout-ref">{labels.layoutRefLabel}</Label>
            <LayoutPicker
              id="layout-ref"
              value={layoutRef}
              onChange={setLayoutRef}
              labels={labels}
              extraValues={currentLayout ? [currentLayout] : []}
            />
            <p className="text-xs text-muted-foreground">{labels.layoutRefHint}</p>
            {layoutError ? <p className="text-xs text-destructive">{layoutError}</p> : null}
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="content-ref">{labels.contentRefLabel}</Label>
            <div className="flex min-w-0 flex-wrap gap-2">
              <Input
                id="content-search"
                value={contentQueryDraft}
                onChange={(event) => setContentQueryDraft(event.target.value)}
                placeholder={labels.contentSearchPlaceholder}
                aria-label={labels.contentSearchLabel}
                className="h-9 min-w-0 flex-1"
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    searchContent();
                  }
                }}
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="shrink-0"
                onClick={searchContent}
              >
                {labels.searchContentActionLabel}
              </Button>
            </div>
            <div className="flex min-w-0 flex-wrap gap-2">
              <select
                id="content-ref"
                className="h-9 min-w-0 flex-1 rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                value={contentRef}
                onChange={(event) => setContentRef(event.target.value)}
              >
                <option value="">{labels.noContentOptionLabel}</option>
                {contentOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
              <Button
                type="button"
                variant="outline"
                disabled={!contentRef}
                onClick={() => setContentRef("")}
              >
                {labels.clearContentLabel}
              </Button>
            </div>
            {contentState.previousCursors.length > 0 || contentState.nextCursor !== null ? (
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={contentOptionsLoading || contentState.previousCursors.length === 0}
                  onClick={() => void contentPager.previous()}
                >
                  {labels.contentPreviousLabel}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={contentOptionsLoading || contentState.nextCursor === null}
                  onClick={() => void contentPager.next()}
                >
                  {labels.contentNextLabel}
                </Button>
              </div>
            ) : null}
            <p className="text-xs text-muted-foreground">{labels.contentRefHint}</p>
            <p className="text-xs text-muted-foreground">
              {labels.contentLocaleScopeTemplate.replace(
                "{locale}",
                formatRouteLocaleOption(contentLocale || defaultLocale),
              )}
            </p>
            {contentOptionsLoading ? (
              <p className="text-xs text-muted-foreground">{labels.optionsLoadingLabel}</p>
            ) : null}
            {contentOptionsError ? (
              <p className="text-xs text-muted-foreground">{labels.contentOptionsErrorLabel}</p>
            ) : null}
            {!contentOptionsLoading && contentOptions.length === 0 && contentQuery ? (
              <p className="text-xs text-muted-foreground">{labels.contentNoMatchesLabel}</p>
            ) : null}
            {!contentOptionsLoading &&
            !contentOptionsError &&
            contentOptions.length === 0 &&
            !contentQuery ? (
              <p className="text-xs text-muted-foreground">
                {labels.contentLocaleEmptyTemplate.replace(
                  "{locale}",
                  formatRouteLocaleOption(contentLocale || defaultLocale),
                )}
              </p>
            ) : null}
          </div>
        </div>

        <div className="rounded-md border border-border bg-muted/20 p-3 text-sm">
          <p>
            {labels.currentLayoutLabel}{" "}
            <span className="font-medium">{selectedLayoutLabel || "—"}</span>
          </p>
          <p>
            {labels.currentContentLabel} <span className="font-medium">{selectedContentLabel}</span>
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={pending}>
            {pending
              ? isNew
                ? labels.creatingLabel
                : labels.savingLabel
              : isNew
                ? labels.createLabel
                : labels.saveLabel}
          </Button>
        </div>
      </form>
    </section>
  );
}

function PageEntryAdminBody({ props }: PageEntryAdminProps) {
  const labels = props;
  const pathname = window.location.pathname;
  const isNew = isNewRoutePath(pathname);
  const routeId = isNew ? "" : routeIdFromPath(pathname);

  if (routeId) {
    return <RouteEditor key={routeId} labels={labels} routeId={routeId} isNew={false} />;
  }
  if (isNew) {
    return <RouteEditor labels={labels} routeId="" isNew />;
  }
  return <RoutesList labels={labels} />;
}

/**
 * Routes workspace (L6/L12): full-width cursor-paged list and a dedicated editor. The page opens
 * because the projection included it; the write scope only narrows the editor.
 */
export function PageEntryAdmin(props: PageEntryAdminProps) {
  const write = useAdminRouteState("pages");
  return (
    <AdminWriteScope state={write.state} onRetry={write.retry}>
      <PageEntryAdminBody {...props} />
    </AdminWriteScope>
  );
}
