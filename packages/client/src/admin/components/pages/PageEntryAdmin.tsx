import { useStateValue } from "@json-render/react";
import { HOME_LAYOUT_KEY } from "@noname/layout-defaults";
import { useMemo, useState } from "react";
import { useAdminRouteState } from "../../../auth/admin-access";
import { Alert, AlertDescription } from "../../../components/ui/alert";
import { Badge } from "../../../components/ui/badge";
import { Button } from "../../../components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "../../../components/ui/card";
import { Input } from "../../../components/ui/input";
import { Label } from "../../../components/ui/label";
import { ROUTING_PAGE_NOT_FOUND, type RoutingPageLoaded } from "../../../core/actions/routing";
import { ADMIN_STATE } from "../../../core/admin-state";
import { useMountAction } from "../../../core/components/MountAction";
import type { ComponentCtx } from "../../../core/components/types";
import { mergeCatalogError, useCatalogSubmit } from "../../../core/use-catalog-submit";
import {
  ROUTING_DEFAULT_LOCALE,
  type RouteView,
  routeIdFromPath,
} from "../../../data/routing-entries";
import { AdminWriteScope } from "../shared/AdminWriteScope";
import { DataTable } from "../shared/DataTable";

type PageEntryLabels = {
  title: string;
  description: string | null;
  saveLabel: string;
  savingLabel: string;
  pageSavedMessage: string;
  createLabel: string;
  creatingLabel: string;
  loadingLabel: string;
  editUrlTreeLabel: string;
  allPagesLinkLabel: string;
  urlTreeLinkLabel: string;
  pageKeyLabel: string;
  localeLabel: string;
  localeColumnHeader: string;
  statusSeparator: string;
  layoutRefLabel: string;
  layoutRefPlaceholder: string;
  contentRefLabel: string;
  contentRefPlaceholder: string;
  contentRefHint: string;
  newPageTitle: string;
  newPageDescription: string;
  newPageKeyLabel: string;
  newPageKeyPlaceholder: string;
  emptyListMessage: string;
  pageKeyColumnHeader: string;
  layoutColumnHeader: string;
  contentRefColumnHeader: string;
  statusColumnHeader: string;
  pageNotFoundPrefix: string;
  pageNotFoundSuffix: string;
  forbiddenLabel: string;
};

type PageEntryAdminProps = ComponentCtx<PageEntryLabels>;

function PageEntryDetailFields({
  page,
  routeId,
  labels,
  loadError,
}: {
  page: RoutingPageLoaded;
  routeId: string;
  labels: PageEntryLabels;
  loadError: string | null | undefined;
}) {
  const { submit, pending, error, success } = useCatalogSubmit();
  const [path, setPath] = useState(page.data.path);
  const [locale, setLocale] = useState(page.data.locale);
  const [layoutRef, setLayoutRef] = useState(page.data.layoutRef);
  const [contentRef, setContentRef] = useState(page.data.contentRef ?? "");
  const [status] = useState(page.status);

  async function handleSave() {
    await submit({
      action: "saveRoutingPage",
      params: {
        id: routeId,
        path,
        locale,
        layoutRef,
        contentRef: contentRef || null,
      },
      successMessage: labels.pageSavedMessage,
    });
  }

  const displayError = mergeCatalogError(error, loadError);

  return (
    <div className="max-w-xl">
      <p className="mb-4 text-sm text-muted-foreground">
        {labels.pageKeyLabel} <span className="font-mono">{page.data.path}</span>{" "}
        <span className="font-mono">{page.data.locale}</span>
        {status ? `${labels.statusSeparator}${status}` : ""}
      </p>

      {displayError ? (
        <Alert variant="destructive" className="mb-4">
          <AlertDescription>{displayError}</AlertDescription>
        </Alert>
      ) : null}
      {success ? (
        <Alert className="mb-4">
          <AlertDescription>{success}</AlertDescription>
        </Alert>
      ) : null}

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void handleSave();
        }}
        className="space-y-4"
      >
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="route-path">{labels.pageKeyLabel}</Label>
          <Input
            id="route-path"
            value={path}
            onChange={(e) => setPath(e.target.value)}
            placeholder={labels.newPageKeyPlaceholder}
            required
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="route-locale">{labels.localeLabel}</Label>
          <Input
            id="route-locale"
            value={locale}
            onChange={(e) => setLocale(e.target.value)}
            placeholder={ROUTING_DEFAULT_LOCALE}
            required
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="layout-ref">{labels.layoutRefLabel}</Label>
          <Input
            id="layout-ref"
            value={layoutRef}
            onChange={(e) => setLayoutRef(e.target.value)}
            placeholder={labels.layoutRefPlaceholder}
            required
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="content-ref">{labels.contentRefLabel}</Label>
          <Input
            id="content-ref"
            value={contentRef}
            onChange={(e) => setContentRef(e.target.value)}
            placeholder={labels.contentRefPlaceholder}
          />
          <p className="text-xs text-muted-foreground">{labels.contentRefHint}</p>
        </div>

        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={pending}>
            {pending ? labels.savingLabel : labels.saveLabel}
          </Button>
          <a
            href="/admin/pages"
            className="inline-flex items-center text-sm text-primary hover:underline"
          >
            {labels.allPagesLinkLabel}
          </a>
          <a
            href="/admin/pages/tree"
            className="inline-flex items-center text-sm text-primary hover:underline"
          >
            {labels.urlTreeLinkLabel}
          </a>
        </div>
      </form>
    </div>
  );
}

function resolvedLoadError(
  labels: PageEntryLabels,
  routeId: string,
  loadError: string | null | undefined,
): string | null | undefined {
  if (loadError !== ROUTING_PAGE_NOT_FOUND) return loadError;
  return `${labels.pageNotFoundPrefix} ${routeId} ${labels.pageNotFoundSuffix}`;
}

function PageEntryAdminBody({ props }: PageEntryAdminProps) {
  const labels = props;
  const routeId = routeIdFromPath(window.location.pathname);
  const createCatalog = useCatalogSubmit();
  const loadAction = routeId ? "loadRoutingPage" : "listRoutingPages";
  const loadParams = useMemo(() => (routeId ? { id: routeId } : null), [routeId]);

  const routes = (useStateValue(ADMIN_STATE.routing.pages) as RouteView[] | undefined) ?? [];
  const currentPage = useStateValue(ADMIN_STATE.routing.currentPage) as
    | RoutingPageLoaded
    | undefined;
  const loading = (useStateValue(ADMIN_STATE.routing.loading) as boolean | undefined) ?? true;
  const loadError = resolvedLoadError(
    labels,
    routeId,
    useStateValue(ADMIN_STATE.routing.error) as string | null | undefined,
  );

  const [newPath, setNewPath] = useState("");
  const [newLocale, setNewLocale] = useState(ROUTING_DEFAULT_LOCALE);

  useMountAction(loadAction, loadParams);

  async function handleCreate() {
    const path = newPath.trim();
    if (!path) return;
    await createCatalog.run(async () => {
      await createCatalog.executeAction("saveRoutingPage", {
        path,
        locale: newLocale.trim() || ROUTING_DEFAULT_LOCALE,
        layoutRef: HOME_LAYOUT_KEY,
        contentRef: null,
      });
      window.location.href = "/admin/pages";
    });
  }

  const listDisplayError = mergeCatalogError(createCatalog.error, loadError);

  if (loading) {
    return <p className="text-sm text-muted-foreground">{labels.loadingLabel}</p>;
  }

  if (!routeId) {
    return (
      <div className="max-w-3xl">
        {labels.description ? (
          <p className="mb-4 text-sm text-muted-foreground">{labels.description}</p>
        ) : null}

        {listDisplayError ? (
          <Alert variant="destructive" className="mb-4">
            <AlertDescription>{listDisplayError}</AlertDescription>
          </Alert>
        ) : null}

        <div className="mb-6 flex flex-wrap gap-2">
          <a
            href="/admin/pages/tree"
            className="inline-flex items-center rounded-md border px-3 py-2 text-sm hover:bg-muted/40"
          >
            {labels.editUrlTreeLabel}
          </a>
        </div>

        <Card className="mb-6">
          <CardHeader>
            <CardTitle className="text-base">{labels.newPageTitle}</CardTitle>
            <CardDescription>{labels.newPageDescription}</CardDescription>
          </CardHeader>
          <CardContent>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleCreate();
              }}
              className="flex flex-wrap items-end gap-3"
            >
              <div className="flex min-w-[200px] flex-1 flex-col gap-1.5">
                <Label htmlFor="new-page-key">{labels.newPageKeyLabel}</Label>
                <Input
                  id="new-page-key"
                  value={newPath}
                  onChange={(e) => setNewPath(e.target.value)}
                  placeholder={labels.newPageKeyPlaceholder}
                  required
                />
              </div>
              <div className="flex w-[140px] flex-col gap-1.5">
                <Label htmlFor="new-page-locale">{labels.localeLabel}</Label>
                <Input
                  id="new-page-locale"
                  value={newLocale}
                  onChange={(e) => setNewLocale(e.target.value)}
                  placeholder={ROUTING_DEFAULT_LOCALE}
                  required
                />
              </div>
              <Button type="submit" disabled={createCatalog.pending}>
                {createCatalog.pending ? labels.creatingLabel : labels.createLabel}
              </Button>
            </form>
          </CardContent>
        </Card>

        {routes.length === 0 ? (
          <p className="text-sm text-muted-foreground">{labels.emptyListMessage}</p>
        ) : (
          <DataTable
            rows={routes}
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
            ]}
          />
        )}
      </div>
    );
  }

  if (!currentPage) {
    return (
      <p className="text-sm text-muted-foreground">
        {labels.pageNotFoundPrefix} <span className="font-mono">{routeId}</span>{" "}
        {labels.pageNotFoundSuffix}
      </p>
    );
  }

  return (
    <PageEntryDetailFields
      key={currentPage.loadedAt}
      page={currentPage}
      routeId={routeId}
      labels={labels}
      loadError={loadError}
    />
  );
}

/**
 * The page opens because the projection included it; the write scope only narrows the page editor
 * (ADMIN-ACCESS §5.1). A failed session read used to print a role message for this panel.
 */
export function PageEntryAdmin(props: PageEntryAdminProps) {
  const write = useAdminRouteState("pages");
  return (
    <AdminWriteScope state={write.state} onRetry={write.retry}>
      <PageEntryAdminBody {...props} />
    </AdminWriteScope>
  );
}
