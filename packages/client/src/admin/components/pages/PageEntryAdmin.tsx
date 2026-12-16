import { useAdminRouteState } from "../../../auth/admin-access";
import { Alert, AlertDescription } from "../../../components/ui/alert";
import { Badge } from "../../../components/ui/badge";
import { Button } from "../../../components/ui/button";
import { Input } from "../../../components/ui/input";
import { Label } from "../../../components/ui/label";
import {
  entryLabel,
  getContentEntry,
  getContentType,
  listContentEntriesPage,
} from "../../../documents/content-entries";
import {
  type LayoutSummary,
  listLayoutOptions,
} from "../../../documents/layout-entries";
import { formatApiError } from "../../../lib/api";
import type { CursorPageFetcher } from "../../../lib/pagination";
import {
  ROUTING_DEFAULT_LOCALE,
  type RouteListQueryInput,
  type RouteView,
  canonicalizeRouteLocaleInput,
  isNewRoutePath,
  listRoutesPage,
  loadRoutingPage,
  normalizeRoutePathInput,
  routeIdFromPath,
  saveRoutingPage,
} from "../../../data/routing-entries";
import { useEffect, useMemo, useState } from "react";
import type { ComponentCtx } from "../../../core/components/types";
import { AdminWriteScope } from "../shared/AdminWriteScope";
import { DataTable } from "../shared/DataTable";
import { useCursorPager } from "../shared/use-cursor-pager";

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
  pageKeyLabel: string;
  pageKeyPlaceholder: string;
  routePathHint: string;
  localeLabel: string;
  localePlaceholder: string;
  layoutRefLabel: string;
  layoutSelectPlaceholder: string;
  layoutRefHint: string;
  layoutRequiredError: string;
  contentRefLabel: string;
  contentRefHint: string;
  contentRefPlaceholder: string;
  noContentOptionLabel: string;
  clearContentLabel: string;
  optionsLoadingLabel: string;
  contentOptionsErrorLabel: string;
  currentLayoutLabel: string;
  currentContentLabel: string;
  pathRequiredError: string;
  pathInvalidError: string;
  localeRequiredError: string;
  localeInvalidError: string;
  pageNotFoundPrefix: string;
  pageNotFoundSuffix: string;
  statusSeparator: string;
  localeColumnHeader: string;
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
  applyFiltersLabel: string;
  clearFiltersLabel: string;
  previousLabel: string;
  nextLabel: string;
  rowsOnThisPageLabel: string;
  retryLabel: string;
};

type PageEntryAdminProps = ComponentCtx<PageEntryLabels>;

const PAGE_SIZE = 25;

type ContentOption = { value: string; label: string };

type StatusFilter = "" | "draft" | "published" | "archived";

function formatUpdated(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

function contentOptionFromDto(entry: {
  id: string;
  type: string;
  label: string;
}): ContentOption {
  return { value: `${entry.type}:${entry.id}`, label: `${entry.label} · ${entry.type}` };
}

async function resolveCurrentContentOption(contentRef: string): Promise<ContentOption | null> {
  const separator = contentRef.indexOf(":");
  if (separator <= 0 || separator === contentRef.length - 1) return null;
  const type = contentRef.slice(0, separator);
  const id = contentRef.slice(separator + 1);
  try {
    const [entry, typeSummary] = await Promise.all([getContentEntry(type, id), getContentType(type)]);
    if (!entry) return null;
    const label = typeSummary
      ? entryLabel(entry, typeSummary.schema, ROUTING_DEFAULT_LOCALE)
      : entry.key;
    return { value: contentRef, label: `${label} · ${type}` };
  } catch {
    return null;
  }
}

function RoutesList({ labels }: { labels: PageEntryLabels }) {
  const [qDraft, setQDraft] = useState("");
  const [statusDraft, setStatusDraft] = useState<StatusFilter>("");
  const [layoutDraft, setLayoutDraft] = useState("");
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<StatusFilter>("");
  const [layoutRef, setLayoutRef] = useState("");
  const [layouts, setLayouts] = useState<LayoutSummary[]>([]);

  const query = useMemo<RouteListQueryInput>(
    () => ({
      ...(q ? { q } : {}),
      ...(status ? { status } : {}),
      ...(layoutRef ? { layoutRef } : {}),
    }),
    [q, status, layoutRef],
  );

  const fetchPage = useMemo<CursorPageFetcher<RouteView, RouteListQueryInput>>(
    () => ({ query: pageQuery, cursor, limit, signal }) =>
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

  useEffect(() => {
    void listLayoutOptions()
      .then((rows) => setLayouts(rows))
      .catch(() => setLayouts([]));
  }, []);

  const hasFilters = Boolean(q || status || layoutRef);
  const errorText = state.error !== null ? formatApiError(state.error) : null;

  function applyFilters() {
    const nextQ = qDraft.trim();
    const nextStatus = statusDraft;
    const nextLayout = layoutDraft.trim();
    if (nextQ === q && nextStatus === status && nextLayout === layoutRef) {
      void pager.loadFirst();
      return;
    }
    setQ(nextQ);
    setStatus(nextStatus);
    setLayoutRef(nextLayout);
  }

  function clearFilters() {
    setQDraft("");
    setStatusDraft("");
    setLayoutDraft("");
    if (!q && !status && !layoutRef) {
      void pager.loadFirst();
      return;
    }
    setQ("");
    setStatus("");
    setLayoutRef("");
  }

  // Every layout used by a visible row stays selectable even before/after options load.
  const layoutFilterOptions = useMemo(() => {
    const names = new Set(layouts.map((layout) => layout.templateName));
    for (const row of state.items) names.add(row.data.layoutRef);
    if (layoutRef) names.add(layoutRef);
    return [...names].sort((left, right) => left.localeCompare(right));
  }, [layouts, state.items, layoutRef]);

  return (
    <section className="w-full space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <form
          className="flex flex-1 flex-wrap items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            applyFilters();
          }}
        >
          <div className="flex min-w-[220px] flex-1 flex-col gap-1.5">
            <Label htmlFor="routes-search">{labels.searchLabel}</Label>
            <Input
              id="routes-search"
              value={qDraft}
              onChange={(event) => setQDraft(event.target.value)}
              placeholder={labels.searchPlaceholder}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="routes-status-filter">{labels.statusFilterLabel}</Label>
            <select
              id="routes-status-filter"
              className="h-9 rounded-md border border-input bg-background px-3 text-sm"
              value={statusDraft}
              onChange={(event) => setStatusDraft(event.target.value as StatusFilter)}
            >
              <option value="">{labels.allStatusesOptionLabel}</option>
              <option value="draft">draft</option>
              <option value="published">published</option>
              <option value="archived">archived</option>
            </select>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="routes-layout-filter">{labels.layoutFilterLabel}</Label>
            <select
              id="routes-layout-filter"
              className="h-9 min-w-[160px] rounded-md border border-input bg-background px-3 text-sm"
              value={layoutDraft}
              onChange={(event) => setLayoutDraft(event.target.value)}
            >
              <option value="">{labels.allLayoutsOptionLabel}</option>
              {layoutFilterOptions.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </div>
          <Button type="submit" variant="outline">
            {labels.applyFiltersLabel}
          </Button>
          <Button type="button" variant="outline" onClick={clearFilters}>
            {labels.clearFiltersLabel}
          </Button>
        </form>
        <a
          href="/admin/pages/new"
          className="inline-flex h-9 items-center rounded-md border border-input px-3 text-sm hover:bg-muted/40"
        >
          {labels.newRouteLinkLabel}
        </a>
      </div>

      {errorText ? (
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center gap-2">
            <span>{errorText}</span>
            <Button type="button" variant="outline" onClick={() => void pager.loadFirst()}>
              {labels.retryLabel}
            </Button>
          </AlertDescription>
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
            window.location.href = `/admin/pages/${encodeURIComponent(row.id)}`;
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
  const [locale, setLocale] = useState(ROUTING_DEFAULT_LOCALE);
  const [layoutRef, setLayoutRef] = useState("");
  const [contentRef, setContentRef] = useState("");

  const [pathError, setPathError] = useState<string | null>(null);
  const [localeError, setLocaleError] = useState<string | null>(null);
  const [layoutError, setLayoutError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const [layoutOptions, setLayoutOptions] = useState<LayoutSummary[]>([]);
  const [contentOptions, setContentOptions] = useState<ContentOption[]>([]);
  const [optionsLoading, setOptionsLoading] = useState(false);
  const [contentOptionsError, setContentOptionsError] = useState<string | null>(null);

  // Load one route when editing; `/admin/pages/new` starts with empty fields.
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

  // Load selector options once the target row is known (or immediately for a new route).
  const optionsKey = isNew ? "new" : route?.id ?? "";
  useEffect(() => {
    if (!optionsKey) return;
    let cancelled = false;
    setOptionsLoading(true);
    setContentOptionsError(null);
    const currentRef = route?.data.contentRef ?? null;
    const currentLayout = route?.data.layoutRef ?? null;
    void (async () => {
      const [layoutsResult, contentResult] = await Promise.allSettled([
        listLayoutOptions(),
        listContentEntriesPage({ limit: 200 }),
      ]);
      let layouts = layoutsResult.status === "fulfilled" ? layoutsResult.value : [];
      if (currentLayout && !layouts.some((layout) => layout.templateName === currentLayout)) {
        layouts = [
          ...layouts,
          {
            templateName: currentLayout,
            segment: "",
            status: "",
            id: "",
            hasContentRef: false,
            contentRef: null,
            updatedAt: "",
          },
        ];
      }
      let options: ContentOption[] = [];
      if (contentResult.status === "fulfilled") {
        options = contentResult.value.items.map((entry) => contentOptionFromDto(entry));
      } else if (contentResult.status === "rejected") {
        if (!cancelled) setContentOptionsError(formatApiError(contentResult.reason));
      }
      if (currentRef && !options.some((option) => option.value === currentRef)) {
        const current = await resolveCurrentContentOption(currentRef);
        if (current) options = [current, ...options];
      }
      if (cancelled) return;
      setLayoutOptions(layouts);
      setContentOptions(options);
    })().finally(() => {
      if (!cancelled) setOptionsLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [optionsKey, route?.data.contentRef, route?.data.layoutRef]);

  const selectedLayoutLabel =
    layoutOptions.find((layout) => layout.templateName === layoutRef)?.templateName || layoutRef;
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
    let invalid = false;
    if (!normalizedPath) {
      setPathError(path.trim() ? labels.pathInvalidError : labels.pathRequiredError);
      invalid = true;
    }
    if (!localeResult.ok) {
      setLocaleError(
        localeResult.reason === "required" ? labels.localeRequiredError : labels.localeInvalidError,
      );
      invalid = true;
    }
    if (!layoutRef) {
      setLayoutError(labels.layoutRequiredError);
      invalid = true;
    }
    if (invalid || !normalizedPath || !localeResult.ok) return;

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
        window.location.href = `/admin/pages/${encodeURIComponent(saved.id)}`;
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
        <a href="/admin/pages" className="text-sm text-primary hover:underline">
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
        <a href="/admin/pages" className="text-sm text-primary hover:underline">
          {labels.allRoutesLinkLabel}
        </a>
      </section>
    );
  }

  return (
    <section className="w-full space-y-4">
      <a href="/admin/pages" className="text-sm text-muted-foreground hover:text-foreground">
        {labels.allRoutesLinkLabel}
      </a>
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
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="route-locale">{labels.localeLabel}</Label>
            <Input
              id="route-locale"
              value={locale}
              onChange={(event) => setLocale(event.target.value)}
              placeholder={labels.localePlaceholder}
              aria-invalid={localeError ? true : undefined}
              required
            />
            {localeError ? <p className="text-xs text-destructive">{localeError}</p> : null}
          </div>
        </div>

        <div className="grid gap-4 md:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="layout-ref">{labels.layoutRefLabel}</Label>
            <select
              id="layout-ref"
              className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
              value={layoutRef}
              onChange={(event) => setLayoutRef(event.target.value)}
              aria-invalid={layoutError ? true : undefined}
              required
            >
              <option value="">{labels.layoutSelectPlaceholder}</option>
              {layoutOptions.map((layout) => (
                <option key={layout.templateName} value={layout.templateName}>
                  {layout.templateName}
                </option>
              ))}
            </select>
            <p className="text-xs text-muted-foreground">{labels.layoutRefHint}</p>
            {layoutError ? <p className="text-xs text-destructive">{layoutError}</p> : null}
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="content-ref">{labels.contentRefLabel}</Label>
            <div className="flex gap-2">
              <select
                id="content-ref"
                className="h-9 min-w-0 flex-1 rounded-md border border-input bg-background px-3 text-sm"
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
            <p className="text-xs text-muted-foreground">{labels.contentRefHint}</p>
            {optionsLoading ? (
              <p className="text-xs text-muted-foreground">{labels.optionsLoadingLabel}</p>
            ) : null}
            {contentOptionsError ? (
              <p className="text-xs text-muted-foreground">{labels.contentOptionsErrorLabel}</p>
            ) : null}
          </div>
        </div>

        <div className="rounded-md border border-border bg-muted/20 p-3 text-sm">
          <p>
            {labels.currentLayoutLabel}{" "}
            <span className="font-medium">{selectedLayoutLabel || "—"}</span>
          </p>
          <p>
            {labels.currentContentLabel}{" "}
            <span className="font-medium">{selectedContentLabel}</span>
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={pending}>
            {pending ? (isNew ? labels.creatingLabel : labels.savingLabel) : isNew ? labels.createLabel : labels.saveLabel}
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
