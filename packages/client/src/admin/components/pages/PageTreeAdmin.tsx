import { useStateValue } from "@json-render/react";
import { useAdminRouteState } from "../../../auth/admin-access";
import { Alert, AlertDescription } from "../../../components/ui/alert";
import { Badge } from "../../../components/ui/badge";
import { ADMIN_STATE } from "../../../core/admin-state";
import { useMountAction } from "../../../core/components/MountAction";
import type { ComponentCtx } from "../../../core/components/types";
import type { RouteView } from "../../../data/routing-entries";
import { AdminWriteScope } from "../shared/AdminWriteScope";
import { DataTable } from "../shared/DataTable";

type PageTreeConfig = {
  locale: string;
  pageDocumentsHref: string;
};

type PageTreeLabels = {
  title: string;
  description: string | null;
  pageDocumentsLinkLabel: string;
  treeLoadingLabel: string;
  forbiddenLabel: string;
  emptyMessage: string;
};

type PageTreeAdminProps = ComponentCtx<PageTreeConfig & PageTreeLabels>;

function PageTreeAdminBody({ props }: PageTreeAdminProps) {
  const labels = props;
  const routes = useStateValue(ADMIN_STATE.routing.pages) as RouteView[] | undefined;
  const loading = (useStateValue(ADMIN_STATE.routing.loading) as boolean | undefined) ?? true;
  const loadError = useStateValue(ADMIN_STATE.routing.error) as string | null | undefined;

  useMountAction("listRoutingPages");

  if (loading) {
    return <p className="text-sm text-muted-foreground">{labels.treeLoadingLabel}</p>;
  }

  return (
    <div className="max-w-3xl">
      {labels.description ? (
        <p className="mb-4 text-sm text-muted-foreground">{labels.description}</p>
      ) : null}

      {loadError ? (
        <Alert variant="destructive" className="mb-4">
          <AlertDescription>{loadError}</AlertDescription>
        </Alert>
      ) : null}

      {routes && routes.length > 0 ? (
        <DataTable
          rows={routes}
          rowKey={(row) => row.id}
          onRowClick={(row) => {
            window.location.href = `/admin/pages/${encodeURIComponent(row.id)}`;
          }}
          columns={[
            {
              key: "path",
              header: "Path",
              cell: (row) => <span className="font-medium">{row.data.path}</span>,
            },
            {
              key: "locale",
              header: "Locale",
              cell: (row) => row.data.locale,
            },
            {
              key: "layout",
              header: "Layout",
              cell: (row) => row.data.layoutRef || "—",
            },
            {
              key: "content",
              header: "Content",
              cell: (row) => row.data.contentRef || "—",
            },
            {
              key: "status",
              header: "Status",
              cell: (row) => (
                <Badge variant={row.status === "published" ? "success" : "muted"}>
                  {row.status}
                </Badge>
              ),
            },
          ]}
        />
      ) : (
        <p className="mb-4 text-sm text-muted-foreground">{labels.emptyMessage}</p>
      )}

      <a
        href={props.pageDocumentsHref}
        className="mt-4 inline-flex items-center text-sm text-primary hover:underline"
      >
        {labels.pageDocumentsLinkLabel}
      </a>
    </div>
  );
}

/**
 * The page opens because the projection included it; the write scope only narrows the route overview
 * (ADMIN-ACCESS §5.1). A failed session read used to print a role message for this panel.
 */
export function PageTreeAdmin(props: PageTreeAdminProps) {
  const write = useAdminRouteState("pages");
  return (
    <AdminWriteScope state={write.state} onRetry={write.retry}>
      <PageTreeAdminBody {...props} />
    </AdminWriteScope>
  );
}
