import "./index.css";
import { previewRoutes } from "@noname/contracts/edge";
import { hostShellLabels } from "@noname/layout-defaults";
import { lazy, type ReactNode, Suspense, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { AuthBar } from "./core/components/AuthBar";
import { appLocationHref, getAppLocation } from "./platform/app-navigation";
import { withAppQuery } from "./platform/app-url-state";
import { initBrowserObservability } from "./platform/browser-observability";
import { CatalogUiShell } from "./platform/catalog-ui-shell";
import { SurfaceBoundary } from "./platform/surface-boundary";
import { useAppPageLoader } from "./platform/use-app-page-loader";
import { useAppRoute } from "./platform/use-app-route";
import { isLoginTemplate } from "./platform-routes";

function AppShell({
  children,
  template,
  lockViewport,
}: Readonly<{ children: ReactNode; template: string; lockViewport?: boolean }>) {
  return <div className={appShellClassName(template, lockViewport)}>{children}</div>;
}

function appShellClassName(template: string, lockViewport?: boolean): string {
  if (lockViewport) return "flex h-dvh flex-col overflow-hidden bg-background";
  if (isLoginTemplate(template)) return "noname-auth flex h-dvh flex-col overflow-hidden";
  return "min-h-screen bg-background";
}

/** Current URL without the preview override — the "exit preview" target. */
function exitPreviewHref(): string {
  return appLocationHref(withAppQuery(getAppLocation(), { previewAudience: null }));
}

/** Leave the preview environment: the cookie is HttpOnly, so the server clears it. */
async function exitEnvironmentPreview(): Promise<void> {
  try {
    await fetch(previewRoutes.exit, { method: "POST", credentials: "same-origin" });
  } finally {
    window.location.assign("/");
  }
}

const EditPageView = lazy(() => import("./editor").then((m) => ({ default: m.EditPageView })));

/**
 * The admin surface is a separate chunk in the build, but a static import still fetched it for every storefront
 * visitor — the chunk was split without being deferred. It loads only when a panel route renders it.
 */
const AdminPlatformView = lazy(() =>
  import("./platform/admin-platform-view").then((m) => ({ default: m.AdminPlatformView })),
);

function App() {
  const labels = hostShellLabels;
  const route = useAppRoute();
  const { storeSlug, pathname, template, adminRoute } = route;
  const page = useAppPageLoader(route);
  const {
    spec,
    composeMode,
    adminPanelSpec,
    adminBaseShellProps,
    registry,
    actionHandlerFactories,
    shellKey,
    layoutTemplateName,
    pageContentRef,
    editorShellSpec,
    layoutRenderAs,
    error,
    notFound,
    loading,
    navigating,
    preview,
    previewMode,
    loadPage,
  } = page;
  const panelRoute = composeMode === "panel";

  useEffect(() => {
    void loadPage();
  }, [loadPage]);

  const hasContent = spec !== null || adminBaseShellProps !== null;

  if (loading && !hasContent) {
    return (
      <AppShell template={template}>
        <div className="flex flex-1 items-center justify-center p-12 text-muted-foreground">
          {labels.loadingLabel}
        </div>
      </AppShell>
    );
  }

  if (notFound) {
    return (
      <AppShell template={template}>
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-12 text-center">
          <h1 className="text-2xl font-semibold">{labels.pageNotFoundTitle}</h1>
          <p className="text-muted-foreground">{labels.pageNotFoundDescription}</p>
          <a
            href="/"
            className="text-sm text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {labels.pageNotFoundHomeLabel}
          </a>
        </div>
      </AppShell>
    );
  }

  if (error && !hasContent) {
    return (
      <AppShell template={template}>
        <div className="flex flex-1 items-center justify-center p-12 text-destructive">
          {labels.errorTemplate.replace("{error}", error)}
        </div>
      </AppShell>
    );
  }

  if (!hasContent || !storeSlug) {
    return (
      <AppShell template={template}>
        <div className="flex flex-1 items-center justify-center p-12 text-muted-foreground">
          {labels.noSpecLabel}
        </div>
      </AppShell>
    );
  }

  const shellRouteKey = shellKey || `${template}:${pathname}`;

  const storefrontRoute = route.platformRoute === false;
  const editorRoute = layoutRenderAs === "editor";

  let mainContent: ReactNode = null;
  if (panelRoute && adminBaseShellProps) {
    mainContent = (
      <SurfaceBoundary surface="admin">
        <AdminPlatformView
          key="admin"
          baseShellProps={adminBaseShellProps}
          panelSpec={adminPanelSpec}
          panelKey={layoutTemplateName || template}
          registry={registry}
          actionHandlerFactories={actionHandlerFactories}
        />
      </SurfaceBoundary>
    );
  } else if (editorRoute && spec && editorShellSpec && layoutTemplateName) {
    mainContent = (
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <Suspense
          fallback={<p className="p-8 text-muted-foreground">{labels.loadingEditorLabel}</p>}
        >
          <EditPageView
            displaySpec={spec}
            shellSpec={editorShellSpec}
            templateName={layoutTemplateName}
            pageContentRef={pageContentRef}
            registry={registry}
            actionHandlerFactories={actionHandlerFactories}
            onReload={() => void loadPage()}
          />
        </Suspense>
      </div>
    );
  } else if (spec) {
    mainContent = (
      <div
        className={
          isLoginTemplate(template) ? "flex min-h-0 flex-1 flex-col overflow-hidden" : undefined
        }
      >
        <SurfaceBoundary surface="storefront">
          <CatalogUiShell
            key={shellRouteKey}
            spec={spec}
            registry={registry}
            actionHandlerFactories={actionHandlerFactories}
          />
        </SurfaceBoundary>
      </div>
    );
  }

  return (
    <AppShell template={template} lockViewport={editorRoute}>
      {!adminRoute && storefrontRoute ? <AuthBar onAuthChange={() => void loadPage()} /> : null}
      {preview ? (
        <div
          className="shrink-0 border-b border-amber-500/40 bg-amber-500/10 px-4 py-2 text-sm text-amber-900 dark:text-amber-200"
          role="status"
        >
          {labels.previewingAudienceLabel} <strong>{preview.audienceKey}</strong>
          {preview.variantId
            ? labels.previewVariantTemplate.replace("{variantId}", preview.variantId)
            : labels.previewNoBindingLabel}
          {labels.previewSeparatorLabel}
          <a className="underline" href={exitPreviewHref()}>
            {labels.exitPreviewLabel}
          </a>
        </div>
      ) : null}
      {previewMode === "preview" ? (
        <div
          className="shrink-0 border-b border-emerald-500/40 bg-emerald-500/10 px-4 py-2 text-sm text-emerald-900 dark:text-emerald-200"
          role="status"
        >
          {labels.previewingUnpublishedLeadLabel}{" "}
          <strong>{labels.previewUnpublishedStrongLabel}</strong>
          {labels.previewEnvironmentNoteLabel}
          {labels.previewSeparatorLabel}
          <button type="button" className="underline" onClick={() => void exitEnvironmentPreview()}>
            {labels.exitPreviewLabel}
          </button>
        </div>
      ) : null}
      {error ? (
        <div className="shrink-0 border-b border-destructive/30 bg-destructive/5 px-4 py-2 text-sm text-destructive">
          {error}
        </div>
      ) : null}
      <div className="relative flex min-h-0 flex-1 flex-col">
        {navigating && !adminRoute ? (
          <div
            className="pointer-events-none absolute inset-x-0 top-0 z-50 h-0.5 animate-pulse bg-primary"
            role="progressbar"
            aria-label={labels.loadingPageAriaLabel}
          />
        ) : null}
        <Suspense
          fallback={
            <div className="flex flex-1 items-center justify-center p-12 text-muted-foreground">
              {labels.loadingThisPageLabel}
            </div>
          }
        >
          {mainContent}
        </Suspense>
      </div>
    </AppShell>
  );
}

const root = document.getElementById("root");
if (root) {
  if (getAppLocation().pathname === "/auth/callback") {
    import("./auth/callback-page").then(({ AuthCallbackPage }) => {
      createRoot(root).render(<AuthCallbackPage />);
    });
  } else {
    void initBrowserObservability();
    createRoot(root).render(<App />);
  }
}
