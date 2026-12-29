import { useActions, useStateValue } from "@json-render/react";
import { localizedRouteUrl } from "@noname/documents";
import { useCallback, useMemo, useState } from "react";
import { useAdminRouteState } from "../../../auth/admin-access";
import { Alert, AlertDescription } from "../../../components/ui/alert";
import { Badge } from "../../../components/ui/badge";
import { Button } from "../../../components/ui/button";
import { Input } from "../../../components/ui/input";
import { Label } from "../../../components/ui/label";
import { useCursorPager } from "../../../components/use-cursor-pager";
import type { LayoutAdminLoaded, LayoutAdminUsedByRoute } from "../../../core/actions/layout";
import { ADMIN_STATE } from "../../../core/admin-state";
import { useMountAction } from "../../../core/components/MountAction";
import type { ComponentCtx } from "../../../core/components/types";
import { mergeCatalogError, useCatalogSubmit } from "../../../core/use-catalog-submit";
import { formatApiError } from "../../../lib/api";
import type { CursorPageFetcher } from "../../../lib/pagination";
import { navigateApp, useAppLocation } from "../../../platform/app-navigation";
import { routePreviewHref } from "../../../data/routing-entries";
import { parseCollectionId } from "../../document-folder";
import {
  createBlankLayoutSpec,
  createLayoutDraft,
  DEFAULT_LAYOUT_SEGMENT,
  isValidLayoutTemplateName,
  type LayoutListQueryInput,
  layoutEditorPath,
  layoutSegmentFromSearch,
  layoutTemplateFromPath,
  listLayoutsPage,
  normalizeLayoutSegment,
  normalizeLayoutTemplateName,
  parseSpecJson,
} from "../../layout-entries";
import { unarchiveDocument } from "../../../documents/document-ops";
import { archiveLayout } from "../../../documents/layout-entries";
import { DocumentHistoryPanel } from "../shared/DocumentHistoryPanel";
import type { DocumentHistoryLabels } from "../shared/resource-history-labels";
import { AdminWriteScope } from "../shared/AdminWriteScope";
import { AdminPageActions } from "../shared/AdminPageSlots";
import { AdminListState } from "../shared/AdminListState";
import { DataTable } from "../shared/DataTable";
import type { DocumentAccessLabels } from "../shared/DocumentAccessFields";
import { DocumentAccessFields } from "../shared/DocumentAccessFields";
import { ContentEntryPicker } from "../shared/ContentEntryPicker";
import type { FolderAccessState } from "../shared/ScopeCollectionPicker";

type LayoutEntryConfig = {
  segment: string;
};

type LayoutEntryLabels = DocumentHistoryLabels & {
  title: string;
  description: string | null;
  saveLabel: string;
  savingLabel: string;
  publishLabel: string;
  publishingLabel: string;
  loadingLabel: string;
  savedMessage?: string;
  saveChangesLabel?: string;
  sessionUnavailableLabel?: string;
  publishedMessage: string;
  allLayoutsLinkLabel: string;
  contentRefLabel: string;
  contentRefHint: string;
  contentLocaleScopeTemplate: string;
  contentLocaleEmptyTemplate: string;
  contentLocaleUnavailableLabel: string;
  contentEmptyLabel: string;
  noContentOptionLabel: string;
  clearContentLabel: string;
  optionsLoadingLabel: string;
  contentOptionsErrorLabel: string;
  contentSearchLabel: string;
  contentSearchPlaceholder: string;
  searchContentActionLabel: string;
  contentNoMatchesLabel: string;
  contentUnavailableLabel: string;
  contentPreviousLabel: string;
  contentNextLabel: string;
  specJsonLabel: string;
  specJsonReadOnlyHint: string;
  editJsonLabel: string;
  advancedTitle: string;
  advancedHint: string;
  openVisualEditorLabel: string;
  openVisualEditorHint: string;
  openVisualEditorTargetTemplate: string;
  openVisualEditorFailedMessage: string;
  openVisualEditorUnavailableMessage: string;
  usedByRoutesHeading: string;
  usedByRoutesEmpty: string;
  usedByRoutesLinkLabel: string;
  usedByRoutesShowMoreLabel: string;
  usedByRoutesLoadingLabel: string;
  templateMetaTemplateLabel: string;
  templateMetaSegmentLabel: string;
  templateMetaStatusLabel: string;
  metaSeparator: string;
  emptyLayoutsMessage: string;
  templateColumnHeader: string;
  segmentColumnHeader: string;
  statusColumnHeader: string;
  contentRefColumnHeader: string;
  hasContentRefYes: string;
  noContentRefLabel: string;
  updatedColumnHeader: string;
  templateNotFoundPrefix: string;
  templateNotFoundSuffix: string;
  forbiddenLabel: string;
  searchLabel: string;
  searchPlaceholder: string;
  statusFilterLabel: string;
  allStatusesOptionLabel: string;
  segmentFilterLabel: string;
  segmentFilterPlaceholder: string;
  applyFiltersLabel: string;
  clearFiltersLabel: string;
  previousLabel: string;
  nextLabel: string;
  rowsOnThisPageLabel: string;
  retryLabel: string;
  noMatchesMessage: string;
  newLayoutLabel: string;
  createLayoutTitle: string;
  createLayoutDescription: string;
  templateNameLabel: string;
  templateNamePlaceholder: string;
  templateNameHint: string;
  templateNameRequiredError: string;
  templateNameInvalidError: string;
  segmentLabel: string;
  segmentPlaceholder: string;
  segmentHint: string;
  createLayoutLabel: string;
  creatingLayoutLabel: string;
  cancelLabel: string;
  layoutsHelp: string;
} & DocumentAccessLabels;

type LayoutEntryAdminProps = ComponentCtx<LayoutEntryConfig & LayoutEntryLabels>;

type LayoutDetailLoaded = Extract<LayoutAdminLoaded, { mode: "detail" }>;

const PAGE_SIZE = 25;

type StatusFilter = "" | "draft" | "published" | "archived";

type LayoutListRow = {
  id: string;
  key: string;
  segment: string;
  status: string;
  contentRef: string | null;
  updatedAt: string;
};

function formatUpdated(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

/**
 * Inline creation panel for a blank layout. It deliberately stays a plain form inside the list
 * surface: the list is spec-driven and has no modal infrastructure, and disabling the write scope
 * via the surrounding fieldset is what gates creation for read-only sessions.
 */
export function LayoutCreatePanel({
  labels,
  onCreated,
  onCancel,
}: {
  labels: LayoutEntryLabels;
  onCreated: (templateName: string, segment: string) => void;
  onCancel: () => void;
}) {
  const [templateName, setTemplateName] = useState("");
  const [segment, setSegment] = useState(DEFAULT_LAYOUT_SEGMENT);
  const [templateError, setTemplateError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function handleCreate() {
    setError(null);
    const normalizedName = normalizeLayoutTemplateName(templateName);
    if (!normalizedName) {
      setTemplateError(labels.templateNameRequiredError);
      return;
    }
    if (!isValidLayoutTemplateName(normalizedName)) {
      setTemplateError(labels.templateNameInvalidError);
      return;
    }
    setTemplateError(null);
    setPending(true);
    try {
      const saved = await createLayoutDraft({
        templateName: normalizedName,
        segment: normalizeLayoutSegment(segment),
        spec: createBlankLayoutSpec(),
      });
      onCreated(saved.key, saved.segment);
    } catch (cause) {
      setError(formatApiError(cause));
    } finally {
      setPending(false);
    }
  }

  return (
    <section
      aria-labelledby="layout-create-title"
      className="rounded-lg border border-border bg-background p-4"
    >
      <div className="mb-4 space-y-1">
        <h2 id="layout-create-title" className="text-base font-semibold">
          {labels.createLayoutTitle}
        </h2>
        <p className="text-sm text-muted-foreground">{labels.createLayoutDescription}</p>
      </div>
      <form
        className="grid gap-4 sm:grid-cols-2"
        onSubmit={(event) => {
          event.preventDefault();
          void handleCreate();
        }}
      >
        <div className="flex min-w-0 flex-col gap-1.5">
          <Label htmlFor="layout-template-name">{labels.templateNameLabel}</Label>
          <Input
            id="layout-template-name"
            value={templateName}
            onChange={(event) => setTemplateName(event.target.value)}
            placeholder={labels.templateNamePlaceholder}
            aria-invalid={templateError ? true : undefined}
            aria-describedby="layout-template-name-hint"
          />
          <p id="layout-template-name-hint" className="text-xs text-muted-foreground">
            {labels.templateNameHint}
          </p>
          {templateError ? (
            <p role="alert" className="text-xs text-destructive">
              {templateError}
            </p>
          ) : null}
        </div>
        <div className="flex min-w-0 flex-col gap-1.5">
          <Label htmlFor="layout-segment">{labels.segmentLabel}</Label>
          <Input
            id="layout-segment"
            value={segment}
            onChange={(event) => setSegment(event.target.value)}
            placeholder={labels.segmentPlaceholder}
            aria-describedby="layout-segment-hint"
          />
          <p id="layout-segment-hint" className="text-xs text-muted-foreground">
            {labels.segmentHint}
          </p>
        </div>
        {error ? (
          <Alert variant="destructive" className="sm:col-span-2">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
        <div className="flex flex-wrap gap-2 sm:col-span-2">
          <Button type="submit" disabled={pending}>
            {pending ? labels.creatingLayoutLabel : labels.createLayoutLabel}
          </Button>
          <Button type="button" variant="outline" disabled={pending} onClick={onCancel}>
            {labels.cancelLabel}
          </Button>
        </div>
      </form>
    </section>
  );
}

function LayoutsList({ labels }: { labels: LayoutEntryLabels }) {
  const [qDraft, setQDraft] = useState("");
  const [statusDraft, setStatusDraft] = useState<StatusFilter>("");
  const [segmentDraft, setSegmentDraft] = useState("");
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<StatusFilter>("");
  const [segment, setSegment] = useState("");
  const [creating, setCreating] = useState(false);

  const query = useMemo<LayoutListQueryInput>(
    () => ({
      ...(q ? { q } : {}),
      ...(status ? { status } : {}),
      ...(segment ? { segment } : {}),
    }),
    [q, status, segment],
  );

  const fetchPage = useMemo<CursorPageFetcher<LayoutListRow, LayoutListQueryInput>>(
    () =>
      ({ query: pageQuery, cursor, limit, signal }) =>
        listLayoutsPage(
          {
            ...pageQuery,
            ...(limit !== undefined ? { limit } : {}),
            ...(cursor !== null ? { cursor } : {}),
          },
          { signal },
        ).then((page) => ({
          items: page.items.map((layout) => ({
            id: layout.id,
            key: layout.key,
            segment: layout.segment,
            status: layout.status,
            contentRef: typeof layout.data.contentRef === "string" ? layout.data.contentRef : null,
            updatedAt: layout.updatedAt,
          })),
          nextCursor: page.nextCursor,
        })),
    [],
  );

  const { pager, state } = useCursorPager<LayoutListRow, LayoutListQueryInput>({
    query,
    limit: PAGE_SIZE,
    fetchPage,
  });

  const hasFilters = Boolean(q || status || segment);
  const errorText = state.error !== null ? formatApiError(state.error) : null;

  function applyFilters() {
    const nextQ = qDraft.trim();
    const nextStatus = statusDraft;
    const nextSegment = segmentDraft.trim();
    if (nextQ === q && nextStatus === status && nextSegment === segment) {
      void pager.loadFirst();
      return;
    }
    setQ(nextQ);
    setStatus(nextStatus);
    setSegment(nextSegment);
  }

  function clearFilters() {
    setQDraft("");
    setStatusDraft("");
    setSegmentDraft("");
    if (!q && !status && !segment) {
      void pager.loadFirst();
      return;
    }
    setQ("");
    setStatus("");
    setSegment("");
  }

  return (
    <section className="w-full space-y-4">
      <p className="max-w-3xl text-sm text-muted-foreground">{labels.layoutsHelp}</p>
      <AdminPageActions>
        <Button
          type="button"
          className="shrink-0 self-start"
          aria-expanded={creating}
          disabled={creating}
          onClick={() => setCreating(true)}
        >
          {labels.newLayoutLabel}
        </Button>
      </AdminPageActions>

      {creating ? (
        <LayoutCreatePanel
          labels={labels}
          onCancel={() => setCreating(false)}
          onCreated={(templateName, createdSegment) => {
            navigateApp(layoutEditorPath(templateName, createdSegment));
          }}
        />
      ) : null}

      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          applyFilters();
        }}
      >
        <div className="flex min-w-[220px] flex-1 flex-col gap-1.5">
          <Label htmlFor="layouts-search">{labels.searchLabel}</Label>
          <Input
            id="layouts-search"
            value={qDraft}
            onChange={(event) => setQDraft(event.target.value)}
            placeholder={labels.searchPlaceholder}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="layouts-status-filter">{labels.statusFilterLabel}</Label>
          <select
            id="layouts-status-filter"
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
          <Label htmlFor="layouts-segment-filter">{labels.segmentFilterLabel}</Label>
          <Input
            id="layouts-segment-filter"
            value={segmentDraft}
            onChange={(event) => setSegmentDraft(event.target.value)}
            placeholder={labels.segmentFilterPlaceholder}
            className="w-[160px]"
          />
        </div>
        <Button type="submit" variant="outline">
          {labels.applyFiltersLabel}
        </Button>
        <Button type="button" variant="outline" onClick={clearFilters}>
          {labels.clearFiltersLabel}
        </Button>
      </form>

      <AdminListState
        loading={state.loading}
        error={errorText}
        itemCount={state.items.length}
        hasFilters={hasFilters}
        loadingLabel={labels.loadingLabel}
        retryLabel={labels.retryLabel}
        onRetry={() => void pager.loadFirst()}
        emptyMessage={labels.emptyLayoutsMessage}
        emptyAction={
          <Button
            type="button"
            className="shrink-0 self-start"
            aria-expanded={creating}
            disabled={creating}
            onClick={() => setCreating(true)}
          >
            {labels.newLayoutLabel}
          </Button>
        }
        noMatchesMessage={labels.noMatchesMessage}
        clearFiltersLabel={labels.clearFiltersLabel}
        onClearFilters={clearFilters}
        pagination={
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
        }
      >
        <DataTable
          rows={[...state.items]}
          rowKey={(layout) => layout.id}
          onRowClick={(layout) => {
            navigateApp(`/admin/layout/${encodeURIComponent(layout.key)}`);
          }}
          columns={[
            {
              key: "template",
              header: labels.templateColumnHeader,
              cell: (layout) => <span className="font-medium">{layout.key}</span>,
            },
            {
              key: "segment",
              header: labels.segmentColumnHeader,
              cell: (layout) => layout.segment,
            },
            {
              key: "status",
              header: labels.statusColumnHeader,
              cell: (layout) => (
                <Badge variant={layout.status === "published" ? "success" : "muted"}>
                  {layout.status}
                </Badge>
              ),
            },
            {
              key: "contentRef",
              header: labels.contentRefColumnHeader,
              cell: (layout) => layout.contentRef || labels.noContentRefLabel,
            },
            {
              key: "updated",
              header: labels.updatedColumnHeader,
              cell: (layout) => formatUpdated(layout.updatedAt),
            },
          ]}
        />
      </AdminListState>
    </section>
  );
}

function LayoutEntryDetailFields({
  loaded,
  labels,
  templateName,
  segment,
  loadError,
  canWrite,
}: {
  loaded: LayoutDetailLoaded;
  labels: LayoutEntryLabels;
  templateName: string;
  segment: string;
  loadError: string | null | undefined;
  canWrite: boolean;
}) {
  const { run, executeAction, error, success } = useCatalogSubmit();
  const { execute } = useActions();
  const [saving, setSaving] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [openingVisualEditor, setOpeningVisualEditor] = useState(false);
  const [routesLoading, setRoutesLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [jsonEditable, setJsonEditable] = useState(false);
  const [layoutId] = useState(loaded.layoutId);
  const [specJson, setSpecJson] = useState(loaded.specJson);
  const [contentRef, setContentRef] = useState(loaded.contentRef);
  const [folderInput, setFolderInput] = useState(loaded.folderInput);
  const status = loaded.status;
  const archived = status === "archived";
  const dirty =
    specJson !== loaded.specJson ||
    contentRef !== loaded.contentRef ||
    folderInput !== loaded.folderInput;
  const saveLabel =
    status === "published" ? (labels.saveChangesLabel ?? labels.saveLabel) : labels.saveLabel;
  const folderAccess: FolderAccessState = loaded.sessionUnavailable
    ? "unavailable"
    : loaded.canBrowseFolders
      ? "allowed"
      : "denied";
  const usedByRoutes = loaded.usedByRoutes ?? [];
  const defaultLocale = loaded.defaultLocale ?? "";
  const primaryRoute = usedByRoutes[0] ?? null;
  const canOpenVisualEditor = primaryRoute !== null && defaultLocale !== "";
  const visualEditorNeedsLocale = primaryRoute !== null && defaultLocale === "";

  async function openVisualEditor(route: LayoutAdminUsedByRoute) {
    if (!defaultLocale) return;
    setPreviewError(null);
    setOpeningVisualEditor(true);
    const tab = window.open("about:blank", "_blank");
    if (tab) tab.opener = null;
    try {
      await execute({
        action: "mintRoutePreviewSession",
        params: { locale: route.locale || null },
      });
      const publicPath = localizedRouteUrl(route.path, route.locale, defaultLocale);
      const href = routePreviewHref(publicPath);
      if (tab) tab.location.href = href;
      else window.location.assign(href);
    } catch (cause) {
      tab?.close();
      setPreviewError(formatApiError(cause, labels.openVisualEditorFailedMessage));
    } finally {
      setOpeningVisualEditor(false);
    }
  }

  async function showMoreRoutes() {
    if (!loaded.usedByRoutesNextCursor) return;
    setRoutesLoading(true);
    try {
      await execute({
        action: "loadLayoutUsedByRoutes",
        params: {
          templateName,
          cursor: loaded.usedByRoutesNextCursor,
        },
      });
    } finally {
      setRoutesLoading(false);
    }
  }

  async function onPublish() {
    if (!layoutId || archived) return;

    await run(
      async () => {
        parseSpecJson(specJson);
        await executeAction("saveLayoutEntry", {
          id: layoutId,
          specJson,
          contentRef: contentRef || null,
          collectionId: parseCollectionId(folderInput),
        });
        await executeAction("publishLayoutEntry", { id: layoutId });
      },
      {
        successMessage: labels.publishedMessage,
        onPendingChange: setPublishing,
      },
    );
  }

  async function handleSave() {
    if (!layoutId || archived) return;

    await run(
      async () => {
        parseSpecJson(specJson);
        await executeAction("saveLayoutEntry", {
          id: layoutId,
          specJson,
          contentRef: contentRef || null,
          collectionId: parseCollectionId(folderInput),
        });
      },
      {
        successMessage: labels.savedMessage,
        onPendingChange: setSaving,
      },
    );
  }

  const displayError = mergeCatalogError(error, loadError);

  return (
    <section className="w-full space-y-4">
      <a href="/admin/layout" className="text-sm text-muted-foreground hover:text-foreground">
        {labels.allLayoutsLinkLabel}
      </a>

      <p className="text-xs text-muted-foreground">
        {labels.templateMetaTemplateLabel} {templateName}
        {labels.metaSeparator}
        {labels.templateMetaSegmentLabel} {segment}
        {labels.metaSeparator}
        {labels.templateMetaStatusLabel} {status}
      </p>
      <p className="max-w-3xl text-sm text-muted-foreground">{labels.layoutsHelp}</p>

      {previewError ? (
        <Alert variant="destructive">
          <AlertDescription>{previewError}</AlertDescription>
        </Alert>
      ) : null}

      <section className="space-y-3 rounded-md border border-border p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <h2 className="text-sm font-semibold">{labels.usedByRoutesHeading}</h2>
            {primaryRoute && canOpenVisualEditor ? (
              <p className="text-xs text-muted-foreground">
                {labels.openVisualEditorTargetTemplate
                  .replace("{path}", primaryRoute.path)
                  .replace("{locale}", primaryRoute.locale)}
              </p>
            ) : null}
            {visualEditorNeedsLocale ? (
              <p className="text-xs text-destructive" role="status">
                {labels.openVisualEditorUnavailableMessage}
              </p>
            ) : null}
          </div>
          {primaryRoute && canOpenVisualEditor ? (
            <Button
              type="button"
              title={labels.openVisualEditorHint}
              disabled={openingVisualEditor || archived}
              aria-busy={openingVisualEditor ? true : undefined}
              onClick={() => void openVisualEditor(primaryRoute)}
            >
              {labels.openVisualEditorLabel}
            </Button>
          ) : null}
        </div>
        {loaded.usedByRoutesError ? (
          <Alert variant="destructive">
            <AlertDescription>{loaded.usedByRoutesError}</AlertDescription>
          </Alert>
        ) : null}
        {!loaded.usedByRoutesError && usedByRoutes.length === 0 ? (
          <p className="text-sm text-muted-foreground">{labels.usedByRoutesEmpty}</p>
        ) : null}
        {usedByRoutes.length > 0 ? (
          <>
            <ul className="space-y-1 text-sm">
              {usedByRoutes.map((route) => (
                <li key={route.id}>
                  <a
                    href={`/admin/routes/${encodeURIComponent(route.id)}`}
                    className="text-primary underline-offset-4 hover:underline"
                  >
                    <span className="font-mono">{route.path}</span>{" "}
                    <span className="text-muted-foreground">{route.locale}</span>
                  </a>
                </li>
              ))}
            </ul>
            {loaded.usedByRoutesNextCursor ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={routesLoading}
                onClick={() => void showMoreRoutes()}
              >
                {routesLoading ? labels.usedByRoutesLoadingLabel : labels.usedByRoutesShowMoreLabel}
              </Button>
            ) : null}
          </>
        ) : null}
        <a
          href="/admin/routes"
          className="inline-block text-sm text-primary underline-offset-4 hover:underline"
        >
          {labels.usedByRoutesLinkLabel}
        </a>
      </section>

      <form
        onSubmit={(event) => {
          event.preventDefault();
          void handleSave();
        }}
        className="flex w-full flex-col gap-4"
      >
        <fieldset disabled={archived} className="m-0 flex min-w-0 flex-col gap-4 border-0 p-0">
          <ContentEntryPicker
            id="contentRef"
            pickerKey="layout-detail"
            value={contentRef}
            onChange={setContentRef}
            locale={defaultLocale}
            labels={labels}
          />

          <DocumentAccessFields
            folderFieldId="layout-entry-folder"
            folderInput={folderInput}
            onFolderInputChange={setFolderInput}
            labels={labels}
            documentId={layoutId ?? undefined}
            showShare={loaded.canManageAccess}
            folderAccess={folderAccess}
          />

          <details className="rounded-md border border-border p-3">
            <summary className="cursor-pointer text-sm font-medium">{labels.advancedTitle}</summary>
            <div className="mt-3 flex flex-col gap-2">
              <p className="text-xs text-muted-foreground">{labels.advancedHint}</p>
              <p className="text-xs text-muted-foreground">{labels.specJsonReadOnlyHint}</p>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={jsonEditable && !archived}
                  onChange={(event) => setJsonEditable(event.target.checked)}
                />
                {labels.editJsonLabel}
              </label>
              <Label htmlFor="specJson">{labels.specJsonLabel}</Label>
              <textarea
                id="specJson"
                value={specJson}
                readOnly={!jsonEditable || archived}
                onChange={(event) => setSpecJson(event.target.value)}
                rows={24}
                spellCheck={false}
                aria-readonly={!jsonEditable || archived}
                className="min-h-[320px] w-full rounded-md border border-input bg-background px-3 py-2 font-mono text-xs leading-relaxed"
              />
            </div>
          </details>
        </fieldset>

        {displayError && (
          <Alert variant="destructive">
            <AlertDescription>{displayError}</AlertDescription>
          </Alert>
        )}

        {success && (
          <Alert>
            <AlertDescription>{success}</AlertDescription>
          </Alert>
        )}

        <div className="flex flex-wrap gap-2">
          {archived ? (
            <Alert>
              <AlertDescription>{labels.archivedNotice}</AlertDescription>
            </Alert>
          ) : (
            <>
              <Button
                type="submit"
                variant={canOpenVisualEditor ? "outline" : "default"}
                disabled={saving || publishing}
              >
                {saving ? labels.savingLabel : saveLabel}
              </Button>
              {loaded.canPublish && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={saving || publishing}
                  onClick={() => void onPublish()}
                >
                  {publishing ? labels.publishingLabel : labels.publishLabel}
                </Button>
              )}
            </>
          )}
        </div>
      </form>

      {layoutId ? (
        <DocumentHistoryPanel
          documentId={layoutId}
          labels={labels}
          previousLabel={labels.previousLabel}
          nextLabel={labels.nextLabel}
          canWrite={canWrite && !loaded.sessionUnavailable}
          archiveAllowed={status === "published" && !dirty && !saving && !publishing}
          refreshKey={loaded.updatedAt}
          archive={() => archiveLayout(layoutId)}
          unarchive={() => unarchiveDocument(layoutId)}
          onResourceChanged={async (change) => {
            if (change === "owner") return;
            await execute({
              action: "loadLayoutAdmin",
              params: { templateName, segment },
            });
          }}
        />
      ) : null}
    </section>
  );
}

function LayoutDetail({
  labels,
  templateName,
  segment,
  canWrite,
}: {
  labels: LayoutEntryLabels;
  templateName: string;
  segment: string;
  canWrite: boolean;
}) {
  const loadParams = useMemo(() => ({ templateName, segment }), [templateName, segment]);
  useMountAction("loadLayoutAdmin", loadParams);

  const loaded = useStateValue(ADMIN_STATE.layout.loaded) as LayoutAdminLoaded | null | undefined;
  const loading = (useStateValue(ADMIN_STATE.layout.loading) as boolean | undefined) ?? true;
  const loadError = useStateValue(ADMIN_STATE.layout.error) as string | null | undefined;

  if (loading) {
    return <p className="text-sm text-muted-foreground">{labels.loadingLabel}</p>;
  }

  if (loaded?.mode !== "detail" || !loaded.layoutId) {
    return (
      <section className="w-full space-y-4">
        <p className="text-sm text-muted-foreground">
          {labels.templateNotFoundPrefix} <strong>{templateName}</strong>{" "}
          {labels.templateNotFoundSuffix}
        </p>
        <a href="/admin/layout" className="text-sm text-primary underline-offset-4 hover:underline">
          {labels.allLayoutsLinkLabel}
        </a>
      </section>
    );
  }

  return (
    <LayoutEntryDetailFields
      key={loaded.loadedAt}
      loaded={loaded}
      labels={labels}
      templateName={templateName}
      segment={segment}
      loadError={loadError}
      canWrite={canWrite}
    />
  );
}

function LayoutEntryAdminBody({ props, canWrite }: LayoutEntryAdminProps & { canWrite: boolean }) {
  const labels = props;
  const location = useAppLocation();
  const segment = layoutSegmentFromSearch(location.search, props.segment);
  const templateName = layoutTemplateFromPath(location.pathname);
  if (!templateName) return <LayoutsList labels={labels} />;
  return (
    <LayoutDetail
      labels={labels}
      templateName={templateName}
      segment={segment}
      canWrite={canWrite}
    />
  );
}

/**
 * The page opens because the projection included it; the write scope only narrows the editing surface
 * (ADMIN-ACCESS §5.1). Publishing is already gated by the load response (`canPublish`), not by route access.
 */
export function LayoutEntryAdmin(props: LayoutEntryAdminProps) {
  const { state: writeState, retry: retryWrite } = useAdminRouteState("layout");
  const { execute } = useActions();
  const loaded = useStateValue(ADMIN_STATE.layout.loaded) as LayoutAdminLoaded | null | undefined;
  const sessionUnavailableLabel = props.props.sessionUnavailableLabel;
  const retrySession = useCallback(() => {
    retryWrite();
    void execute({ action: "refreshLayoutAdminSession" });
  }, [execute, retryWrite]);
  return (
    <>
      {loaded?.mode === "detail" && loaded.sessionUnavailable && sessionUnavailableLabel ? (
        <Alert>
          <AlertDescription className="flex flex-wrap items-center gap-2">
            <span>{sessionUnavailableLabel}</span>
            <Button type="button" size="sm" variant="outline" onClick={retrySession}>
              {props.props.retryLabel}
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}
      <AdminWriteScope state={writeState} onRetry={retrySession}>
        <LayoutEntryAdminBody {...props} canWrite={writeState === "allowed"} />
      </AdminWriteScope>
    </>
  );
}
