import { useActions, useStateValue } from "@json-render/react";
import type { AdminComponentProps } from "@noname/catalog";
import {
  type AdminPanelData,
  type AdminPanelDto,
  type AdminRouteData,
  type AdminRouteDto,
  type AdminRouteSurface,
  adminPanelDraftSchema,
  adminPanelSaveSchema,
  adminPanelSpecSchema,
  adminRouteDraftSchema,
  adminRouteSaveSchema,
} from "@noname/contracts";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  PLATFORM_ADMIN_ERROR_CODES,
  type PlatformAdminError,
  type PlatformAdminListState,
  type PlatformAdminNotice,
  type PlatformAdminPanelQuery,
  type PlatformAdminPanelReferenceState,
  type PlatformAdminRouteQuery,
  type PlatformAdminSelection,
  type PlatformAdminStatus,
  type PlatformAdminVersionsState,
} from "../../../core/actions/platform-admin";
import { ADMIN_STATE } from "../../../core/admin-state";
import { useMountAction } from "../../../core/components/MountAction";
import type { ComponentCtx } from "../../../core/components/types";
import {
  ADMIN_PANEL_CAPABILITIES,
  ADMIN_PANEL_CAPABILITY_KEYS,
  isRegisteredAdminPanelCapability,
} from "../../../platform/admin-panel-capabilities";

/**
 * Platform-only manager for admin panels and routes.
 *
 * This is a catalog capability component: it renders `$state` written by `core/actions/platform-admin.ts`
 * and never calls `fetch` itself. Copy is flat catalog props from the dedicated label schema; the capability
 * renderer supplies the defaults from `@noname/layout-defaults/platform-admin-manager-labels`.
 *
 * Capability vocabulary (which panelKey values are legal) and the manifest capability -> component mapping
 * live in `platform/admin-panel-capabilities.ts`.
 */
export type AdminRoutesManagerProps = AdminComponentProps<"AdminRoutesManager">;

type RouteListState = PlatformAdminListState<AdminRouteDto, PlatformAdminRouteQuery>;
type PanelListState = PlatformAdminListState<AdminPanelDto, PlatformAdminPanelQuery>;
type LocalIssue = { path: string; message: string };
type FormAction =
  | "createPlatformAdminRoute"
  | "savePlatformAdminRoute"
  | "publishPlatformAdminRoute"
  | "archivePlatformAdminRoute"
  | "createPlatformAdminPanel"
  | "savePlatformAdminPanel"
  | "publishPlatformAdminPanel"
  | "archivePlatformAdminPanel";

const inputClass =
  "w-full rounded border border-border bg-background px-2 py-1 text-sm text-foreground disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const buttonClass =
  "rounded border border-border bg-background px-3 py-1 text-sm text-foreground hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const primaryButtonClass =
  "rounded bg-primary px-3 py-1 text-sm text-primary-foreground hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2";
const dangerButtonClass =
  "rounded border border-destructive px-3 py-1 text-sm text-destructive hover:bg-destructive/10 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const badgeClass =
  "inline-flex items-center rounded-full border border-border px-2 py-0.5 text-xs text-muted-foreground";
const ROUTE_SURFACES: readonly AdminRouteSurface[] = ["platform", "tenant", "both"];

function filled(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in values ? String(values[key]) : match,
  );
}

function issuesOf(error: {
  issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey>; message: string }>;
}): LocalIssue[] {
  return error.issues.map((issue) => ({
    path: issue.path.map(String).join("."),
    message: issue.message,
  }));
}

function issueText(props: AdminRoutesManagerProps, issue: LocalIssue): string {
  return issue.path
    ? filled(props.validationIssueTemplate, { path: issue.path, message: issue.message })
    : issue.message;
}

function statusLabel(props: AdminRoutesManagerProps, status: PlatformAdminStatus): string {
  switch (status) {
    case "draft":
      return props.statusDraftLabel;
    case "published":
      return props.statusPublishedLabel;
    case "archived":
      return props.statusArchivedLabel;
  }
}

function surfaceLabel(props: AdminRoutesManagerProps, surface: AdminRouteSurface): string {
  switch (surface) {
    case "platform":
      return props.surfacePlatformLabel;
    case "tenant":
      return props.surfaceTenantLabel;
    case "both":
      return props.surfaceBothLabel;
  }
}

function errorText(props: AdminRoutesManagerProps, error: PlatformAdminError): string {
  switch (error.code) {
    case PLATFORM_ADMIN_ERROR_CODES.routesLoad:
      return props.routeLoadFailedMessage;
    case PLATFORM_ADMIN_ERROR_CODES.panelsLoad:
      return props.panelLoadFailedMessage;
    case PLATFORM_ADMIN_ERROR_CODES.versionsLoad:
      return props.versionLoadFailedMessage;
    case PLATFORM_ADMIN_ERROR_CODES.validation:
      return props.validationFailedMessage;
    case PLATFORM_ADMIN_ERROR_CODES.create:
      return props.createFailedMessage;
    case PLATFORM_ADMIN_ERROR_CODES.save:
      return props.saveFailedMessage;
    case PLATFORM_ADMIN_ERROR_CODES.publish:
      return props.publishFailedMessage;
    case PLATFORM_ADMIN_ERROR_CODES.archive:
      return props.archiveFailedMessage;
    default:
      return error.message
        ? filled(props.errorDetailTemplate, { message: error.message, code: error.code })
        : props.errorGenericLabel;
  }
}

function noticeText(props: AdminRoutesManagerProps, notice: PlatformAdminNotice): string {
  switch (notice.kind) {
    case "created":
      return filled(props.createdNoticeTemplate, { title: notice.title });
    case "saved":
      return filled(props.savedNoticeTemplate, { title: notice.title });
    case "published":
      return filled(props.publishedNoticeTemplate, { title: notice.title });
    case "archived":
      return filled(props.archivedNoticeTemplate, { title: notice.title });
  }
}

function Field({
  id,
  label,
  hint,
  children,
}: Readonly<{ id: string; label: string; hint?: string | null; children: ReactNode }>) {
  return (
    <div className="min-w-0 space-y-1">
      <label htmlFor={id} className="block text-sm font-medium text-foreground">
        {label}
      </label>
      {children}
      {hint ? (
        <p id={`${id}-hint`} className="text-xs text-muted-foreground">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

function IssueList({
  props,
  issues,
}: Readonly<{ props: AdminRoutesManagerProps; issues: readonly LocalIssue[] }>) {
  if (issues.length === 0) return null;
  return (
    <div
      role="alert"
      className="space-y-1 rounded border border-destructive/50 bg-destructive/5 p-3 text-sm text-destructive"
    >
      <p className="font-medium">{props.validationErrorLabel}</p>
      <ul className="list-disc space-y-1 pl-5">
        {issues.map((issue) => (
          <li key={`${issue.path}:${issue.message}`}>{issueText(props, issue)}</li>
        ))}
      </ul>
    </div>
  );
}

function ErrorAlert({
  props,
  error,
  onRetry,
}: Readonly<{
  props: AdminRoutesManagerProps;
  error: PlatformAdminError | null | undefined;
  onRetry?: () => void;
}>) {
  if (!error) return null;
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center justify-between gap-2 rounded border border-destructive/50 bg-destructive/5 p-3 text-sm text-destructive"
    >
      <p>{errorText(props, error)}</p>
      {onRetry ? (
        <button type="button" className={buttonClass} onClick={onRetry}>
          {props.retryLabel}
        </button>
      ) : null}
    </div>
  );
}

function PagerControls({
  props,
  pageCursors,
  nextCursor,
  loading,
  onPrevious,
  onNext,
}: Readonly<{
  props: AdminRoutesManagerProps;
  pageCursors: readonly (string | null)[];
  nextCursor: string | null;
  loading: boolean;
  onPrevious: () => void;
  onNext: () => void;
}>) {
  const page = Math.max(1, pageCursors.length);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <button
        type="button"
        className={buttonClass}
        disabled={loading || page <= 1}
        onClick={onPrevious}
      >
        {props.previousPageLabel}
      </button>
      <span className="text-xs text-muted-foreground" aria-live="polite">
        {filled(props.pageTemplate, { page })}
      </span>
      <button
        type="button"
        className={buttonClass}
        disabled={loading || nextCursor === null}
        onClick={onNext}
      >
        {props.nextPageLabel}
      </button>
    </div>
  );
}

function PermissionList({
  props,
  permissions,
}: Readonly<{ props: AdminRoutesManagerProps; permissions: readonly string[] }>) {
  if (permissions.length === 0) {
    return <span className="text-muted-foreground">{props.noneLabel}</span>;
  }
  return (
    <ul className="flex flex-wrap gap-1">
      {permissions.map((permission) => (
        <li key={permission}>
          <code className="rounded bg-muted px-1 py-0.5 text-xs">{permission}</code>
        </li>
      ))}
    </ul>
  );
}

function RevisionText({
  props,
  revision,
  publishedRevision,
}: Readonly<{
  props: AdminRoutesManagerProps;
  revision: number;
  publishedRevision: number | null;
}>) {
  return (
    <div className="space-y-0.5 text-xs">
      <div>{filled(props.revisionTemplate, { revision })}</div>
      <div className="text-muted-foreground">
        {publishedRevision === null
          ? props.notPublishedLabel
          : filled(props.liveRevisionTemplate, { publishedRevision })}
      </div>
    </div>
  );
}

/**
 * Modal destructive-confirmation dialog.
 *
 * Rendered through a portal into `document.body`; every other body child is made inert and
 * aria-hidden while open. Focus moves to Cancel (the least destructive action), Tab is trapped,
 * Escape cancels, and focus returns to the Archive trigger on close.
 */
function ArchiveConfirmDialog({
  props,
  title,
  onConfirm,
  onCancel,
  triggerRef,
}: Readonly<{
  props: AdminRoutesManagerProps;
  title: string;
  onConfirm: () => void;
  onCancel: () => void;
  triggerRef: { current: HTMLButtonElement | null };
}>) {
  const labelId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const trigger = triggerRef.current;
    const background = [...document.body.children].filter(
      (child): child is HTMLElement => child !== dialog && child instanceof HTMLElement,
    );
    const restore = background.map((element) => ({
      element,
      inert: element.hasAttribute("inert"),
      ariaHidden: element.getAttribute("aria-hidden"),
    }));
    for (const { element } of restore) {
      element.setAttribute("inert", "");
      element.setAttribute("aria-hidden", "true");
    }
    cancelRef.current?.focus();
    return () => {
      for (const { element, inert, ariaHidden } of restore) {
        if (inert) element.setAttribute("inert", "");
        else element.removeAttribute("inert");
        if (ariaHidden === null) element.removeAttribute("aria-hidden");
        else element.setAttribute("aria-hidden", ariaHidden);
      }
      if (trigger?.isConnected) trigger.focus();
    };
  }, [triggerRef]);

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onCancel();
      return;
    }
    if (event.key !== "Tab") return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    const focusable = [...dialog.querySelectorAll<HTMLElement>("button")].filter(
      (button) => !button.hasAttribute("disabled"),
    );
    if (focusable.length === 0) {
      event.preventDefault();
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (!first || !last) return;
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    } else if (!dialog.contains(document.activeElement)) {
      event.preventDefault();
      first.focus();
    }
  };

  return createPortal(
    <div
      ref={dialogRef}
      role="alertdialog"
      aria-modal="true"
      aria-labelledby={labelId}
      onKeyDown={onKeyDown}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
    >
      <div className="w-full max-w-md space-y-3 rounded border border-border bg-background p-4 text-sm text-foreground shadow-lg">
        <p id={labelId}>{filled(props.archiveConfirmTemplate, { title })}</p>
        <div className="flex flex-wrap justify-end gap-2">
          <button ref={cancelRef} type="button" className={buttonClass} onClick={onCancel}>
            {props.cancelLabel}
          </button>
          <button type="button" className={dangerButtonClass} onClick={onConfirm}>
            {props.confirmArchiveLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

function RoutesList({
  props,
  state,
  panels,
}: Readonly<{
  props: AdminRoutesManagerProps;
  state: RouteListState | undefined;
  panels: PanelListState | undefined;
}>) {
  const { execute } = useActions();
  const run = (action: string, params?: Record<string, unknown>) => {
    void execute({ action, ...(params !== undefined ? { params } : {}) });
  };
  const [q, setQ] = useState(state?.query.q ?? "");
  const [status, setStatus] = useState<PlatformAdminStatus | "">(state?.query.status ?? "");
  const [surface, setSurface] = useState<AdminRouteSurface | "">(state?.query.surface ?? "");
  const [permission, setPermission] = useState("");

  const items = state?.items ?? [];
  const visible = permission.trim()
    ? items.filter((route) => route.data.requiredPermissions.includes(permission.trim()))
    : items;
  const loading = Boolean(state?.loading);
  const panelTitle = (panelRef: string) =>
    panels?.items.find((panel) => panel.id === panelRef)?.data.title ?? panelRef;

  const apply = () => {
    const query: Record<string, unknown> = {};
    if (q.trim()) query.q = q.trim();
    if (status) query.status = status;
    if (surface) query.surface = surface;
    run("loadPlatformAdminRoutes", query);
  };
  const reset = () => {
    setQ("");
    setStatus("");
    setSurface("");
    setPermission("");
    run("loadPlatformAdminRoutes", {});
  };
  const select = (route: AdminRouteDto) => run("selectPlatformAdminRoute", route);

  return (
    <section className="space-y-4" aria-busy={loading || undefined}>
      <form
        className="flex flex-wrap items-end gap-3 rounded border border-border p-3"
        onSubmit={(event) => {
          event.preventDefault();
          apply();
        }}
      >
        <div className="min-w-[12rem] flex-1">
          <Field id="platform-admin-routes-search" label={props.searchLabel}>
            <input
              id="platform-admin-routes-search"
              className={inputClass}
              value={q}
              onChange={(event) => setQ(event.target.value)}
              placeholder={props.searchPlaceholder}
              aria-label={props.searchLabel}
            />
          </Field>
        </div>
        <Field id="platform-admin-routes-status" label={props.statusFilterLabel}>
          <select
            id="platform-admin-routes-status"
            className={inputClass}
            value={status}
            onChange={(event) => setStatus(event.target.value as PlatformAdminStatus | "")}
            aria-label={props.statusFilterLabel}
          >
            <option value="">{props.statusFilterAnyLabel}</option>
            <option value="draft">{props.statusDraftLabel}</option>
            <option value="published">{props.statusPublishedLabel}</option>
            <option value="archived">{props.statusArchivedLabel}</option>
          </select>
        </Field>
        <Field id="platform-admin-routes-surface" label={props.surfaceFilterLabel}>
          <select
            id="platform-admin-routes-surface"
            className={inputClass}
            value={surface}
            onChange={(event) => setSurface(event.target.value as AdminRouteSurface | "")}
            aria-label={props.surfaceFilterLabel}
          >
            <option value="">{props.surfaceFilterAnyLabel}</option>
            <option value="platform">{props.surfacePlatformLabel}</option>
            <option value="tenant">{props.surfaceTenantLabel}</option>
            <option value="both">{props.surfaceBothLabel}</option>
          </select>
        </Field>
        <div className="min-w-[14rem] flex-1">
          <Field
            id="platform-admin-routes-permission"
            label={props.permissionFilterLabel}
            hint={props.permissionFilterHint}
          >
            <input
              id="platform-admin-routes-permission"
              className={inputClass}
              value={permission}
              onChange={(event) => setPermission(event.target.value)}
              placeholder={props.permissionFilterPlaceholder}
              aria-label={props.permissionFilterLabel}
              aria-describedby="platform-admin-routes-permission-hint"
            />
          </Field>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="submit" className={primaryButtonClass} disabled={loading}>
            {props.applyFiltersLabel}
          </button>
          <button type="button" className={buttonClass} onClick={reset} disabled={loading}>
            {props.resetFiltersLabel}
          </button>
          <button
            type="button"
            className={buttonClass}
            onClick={() => run("loadPlatformAdminRoutes")}
            disabled={loading}
          >
            {loading ? props.refreshingLabel : props.refreshLabel}
          </button>
        </div>
      </form>

      <ErrorAlert
        props={props}
        error={state?.error}
        onRetry={() => run("loadPlatformAdminRoutes")}
      />

      {!state || (loading && items.length === 0) ? (
        <p className="text-sm text-muted-foreground">{props.loadingRoutesLabel}</p>
      ) : null}
      {state && !loading && !state.error && items.length === 0 ? (
        <p className="text-sm text-muted-foreground">{props.routesEmptyLabel}</p>
      ) : null}
      {state && items.length > 0 && visible.length === 0 ? (
        <p className="text-sm text-muted-foreground">{props.permissionFilterEmptyLabel}</p>
      ) : null}

      {visible.length > 0 ? (
        <>
          <div className="hidden overflow-x-auto rounded border border-border md:block">
            <table
              className="hidden w-full text-left text-sm md:table"
              aria-label={props.routesListAriaLabel}
            >
              <thead className="border-b border-border text-xs text-muted-foreground">
                <tr>
                  <th scope="col" className="px-3 py-2 font-medium">
                    {props.routeColumnHeader}
                  </th>
                  <th scope="col" className="px-3 py-2 font-medium">
                    {props.pathColumnHeader}
                  </th>
                  <th scope="col" className="px-3 py-2 font-medium">
                    {props.statusColumnHeader}
                  </th>
                  <th scope="col" className="px-3 py-2 font-medium">
                    {props.surfaceColumnHeader}
                  </th>
                  <th scope="col" className="px-3 py-2 font-medium">
                    {props.sectionColumnHeader}
                  </th>
                  <th scope="col" className="px-3 py-2 font-medium">
                    {props.permissionsColumnHeader}
                  </th>
                  <th scope="col" className="px-3 py-2 font-medium">
                    {props.revisionColumnHeader}
                  </th>
                  <th scope="col" className="px-3 py-2 font-medium">
                    {props.actionsColumnHeader}
                  </th>
                </tr>
              </thead>
              <tbody>
                {visible.map((route) => (
                  <tr key={route.id} className="border-t border-border align-top">
                    <td className="px-3 py-2">
                      <div className="font-medium">{route.data.title}</div>
                      <div className="text-xs text-muted-foreground">
                        {panelTitle(route.data.panelRef)}
                      </div>
                      {route.data.system ? (
                        <span className={`${badgeClass} mt-1`}>{props.systemBadgeLabel}</span>
                      ) : null}
                    </td>
                    <td className="px-3 py-2">
                      <code className="text-xs">{route.data.path}</code>
                    </td>
                    <td className="px-3 py-2">
                      <span className={badgeClass}>{statusLabel(props, route.status)}</span>
                    </td>
                    <td className="px-3 py-2">{surfaceLabel(props, route.data.surface)}</td>
                    <td className="px-3 py-2">
                      {filled(props.sectionOrderTemplate, {
                        section: route.data.section,
                        order: route.data.order,
                      })}
                    </td>
                    <td className="px-3 py-2">
                      <PermissionList props={props} permissions={route.data.requiredPermissions} />
                    </td>
                    <td className="px-3 py-2">
                      <RevisionText
                        props={props}
                        revision={route.revision}
                        publishedRevision={route.publishedRevision}
                      />
                    </td>
                    <td className="px-3 py-2">
                      <button
                        type="button"
                        className={buttonClass}
                        aria-label={filled(props.editingAriaTemplate, {
                          title: route.data.title,
                        })}
                        onClick={() => select(route)}
                      >
                        {props.editLabel}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ul className="space-y-3 md:hidden" aria-label={props.routesListAriaLabel}>
            {visible.map((route) => (
              <li key={route.id} className="rounded border border-border p-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-medium">{route.data.title}</div>
                    <div className="text-xs text-muted-foreground">
                      {panelTitle(route.data.panelRef)}
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    <span className={badgeClass}>{statusLabel(props, route.status)}</span>
                    {route.data.system ? (
                      <span className={badgeClass}>{props.systemBadgeLabel}</span>
                    ) : null}
                  </div>
                </div>
                <dl className="mt-3 grid grid-cols-1 gap-2 text-xs">
                  <div>
                    <dt className="text-muted-foreground">{props.pathColumnHeader}</dt>
                    <dd>
                      <code>{route.data.path}</code>
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">{props.surfaceColumnHeader}</dt>
                    <dd>{surfaceLabel(props, route.data.surface)}</dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">{props.sectionColumnHeader}</dt>
                    <dd>
                      {filled(props.sectionOrderTemplate, {
                        section: route.data.section,
                        order: route.data.order,
                      })}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">{props.permissionsColumnHeader}</dt>
                    <dd>
                      <PermissionList props={props} permissions={route.data.requiredPermissions} />
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">{props.revisionColumnHeader}</dt>
                    <dd>
                      <RevisionText
                        props={props}
                        revision={route.revision}
                        publishedRevision={route.publishedRevision}
                      />
                    </dd>
                  </div>
                </dl>
                <div className="mt-3">
                  <button
                    type="button"
                    className={buttonClass}
                    aria-label={filled(props.editingAriaTemplate, {
                      title: route.data.title,
                    })}
                    onClick={() => select(route)}
                  >
                    {props.editLabel}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </>
      ) : null}

      {state ? (
        <PagerControls
          props={props}
          pageCursors={state.pageCursors}
          nextCursor={state.nextCursor}
          loading={loading}
          onPrevious={() => run("previousPlatformAdminRoutesPage")}
          onNext={() => run("nextPlatformAdminRoutesPage")}
        />
      ) : null}
    </section>
  );
}

function PanelsList({
  props,
  state,
}: Readonly<{ props: AdminRoutesManagerProps; state: PanelListState | undefined }>) {
  const { execute } = useActions();
  const run = (action: string, params?: Record<string, unknown>) => {
    void execute({ action, ...(params !== undefined ? { params } : {}) });
  };
  const [q, setQ] = useState(state?.query.q ?? "");
  const [status, setStatus] = useState<PlatformAdminStatus | "">(state?.query.status ?? "");
  const items = state?.items ?? [];
  const loading = Boolean(state?.loading);

  const apply = () => {
    const query: Record<string, unknown> = {};
    if (q.trim()) query.q = q.trim();
    if (status) query.status = status;
    run("loadPlatformAdminPanels", query);
  };
  const reset = () => {
    setQ("");
    setStatus("");
    run("loadPlatformAdminPanels", {});
  };
  const select = (panel: AdminPanelDto) => run("selectPlatformAdminPanel", panel);

  const renderModeText = (panel: AdminPanelDto) =>
    panel.data.renderMode === "capability"
      ? `${props.renderModeCapabilityLabel}${panel.data.panelKey ? `: ${panel.data.panelKey}` : ""}`
      : props.renderModeSpecLabel;

  return (
    <section className="space-y-4" aria-busy={loading || undefined}>
      <form
        className="flex flex-wrap items-end gap-3 rounded border border-border p-3"
        onSubmit={(event) => {
          event.preventDefault();
          apply();
        }}
      >
        <div className="min-w-[12rem] flex-1">
          <Field id="platform-admin-panels-search" label={props.searchLabel}>
            <input
              id="platform-admin-panels-search"
              className={inputClass}
              value={q}
              onChange={(event) => setQ(event.target.value)}
              placeholder={props.searchPlaceholder}
              aria-label={props.searchLabel}
            />
          </Field>
        </div>
        <Field id="platform-admin-panels-status" label={props.statusFilterLabel}>
          <select
            id="platform-admin-panels-status"
            className={inputClass}
            value={status}
            onChange={(event) => setStatus(event.target.value as PlatformAdminStatus | "")}
            aria-label={props.statusFilterLabel}
          >
            <option value="">{props.statusFilterAnyLabel}</option>
            <option value="draft">{props.statusDraftLabel}</option>
            <option value="published">{props.statusPublishedLabel}</option>
            <option value="archived">{props.statusArchivedLabel}</option>
          </select>
        </Field>
        <div className="flex flex-wrap gap-2">
          <button type="submit" className={primaryButtonClass} disabled={loading}>
            {props.applyFiltersLabel}
          </button>
          <button type="button" className={buttonClass} onClick={reset} disabled={loading}>
            {props.resetFiltersLabel}
          </button>
          <button
            type="button"
            className={buttonClass}
            onClick={() => run("loadPlatformAdminPanels")}
            disabled={loading}
          >
            {loading ? props.refreshingLabel : props.refreshLabel}
          </button>
        </div>
      </form>

      <ErrorAlert
        props={props}
        error={state?.error}
        onRetry={() => run("loadPlatformAdminPanels")}
      />

      {!state || (loading && items.length === 0) ? (
        <p className="text-sm text-muted-foreground">{props.loadingPanelsLabel}</p>
      ) : null}
      {state && !loading && !state.error && items.length === 0 ? (
        <p className="text-sm text-muted-foreground">{props.panelsEmptyLabel}</p>
      ) : null}

      {items.length > 0 ? (
        <>
          <div className="hidden overflow-x-auto rounded border border-border md:block">
            <table
              className="hidden w-full text-left text-sm md:table"
              aria-label={props.panelsListAriaLabel}
            >
              <thead className="border-b border-border text-xs text-muted-foreground">
                <tr>
                  <th scope="col" className="px-3 py-2 font-medium">
                    {props.panelColumnHeader}
                  </th>
                  <th scope="col" className="px-3 py-2 font-medium">
                    {props.renderModeColumnHeader}
                  </th>
                  <th scope="col" className="px-3 py-2 font-medium">
                    {props.statusColumnHeader}
                  </th>
                  <th scope="col" className="px-3 py-2 font-medium">
                    {props.revisionColumnHeader}
                  </th>
                  <th scope="col" className="px-3 py-2 font-medium">
                    {props.actionsColumnHeader}
                  </th>
                </tr>
              </thead>
              <tbody>
                {items.map((panel) => (
                  <tr key={panel.id} className="border-t border-border align-top">
                    <td className="px-3 py-2">
                      <div className="font-medium">{panel.data.title}</div>
                      {panel.data.description ? (
                        <div className="text-xs text-muted-foreground">
                          {panel.data.description}
                        </div>
                      ) : null}
                    </td>
                    <td className="px-3 py-2 text-xs">{renderModeText(panel)}</td>
                    <td className="px-3 py-2">
                      <span className={badgeClass}>{statusLabel(props, panel.status)}</span>
                    </td>
                    <td className="px-3 py-2">
                      <RevisionText
                        props={props}
                        revision={panel.revision}
                        publishedRevision={panel.publishedRevision}
                      />
                    </td>
                    <td className="px-3 py-2">
                      <button
                        type="button"
                        className={buttonClass}
                        aria-label={filled(props.editingAriaTemplate, {
                          title: panel.data.title,
                        })}
                        onClick={() => select(panel)}
                      >
                        {props.editLabel}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ul className="space-y-3 md:hidden" aria-label={props.panelsListAriaLabel}>
            {items.map((panel) => (
              <li key={panel.id} className="rounded border border-border p-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-medium">{panel.data.title}</div>
                    {panel.data.description ? (
                      <div className="text-xs text-muted-foreground">{panel.data.description}</div>
                    ) : null}
                  </div>
                  <span className={badgeClass}>{statusLabel(props, panel.status)}</span>
                </div>
                <dl className="mt-3 grid grid-cols-1 gap-2 text-xs">
                  <div>
                    <dt className="text-muted-foreground">{props.renderModeColumnHeader}</dt>
                    <dd>{renderModeText(panel)}</dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">{props.revisionColumnHeader}</dt>
                    <dd>
                      <RevisionText
                        props={props}
                        revision={panel.revision}
                        publishedRevision={panel.publishedRevision}
                      />
                    </dd>
                  </div>
                </dl>
                <div className="mt-3">
                  <button
                    type="button"
                    className={buttonClass}
                    aria-label={filled(props.editingAriaTemplate, {
                      title: panel.data.title,
                    })}
                    onClick={() => select(panel)}
                  >
                    {props.editLabel}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </>
      ) : null}

      {state ? (
        <PagerControls
          props={props}
          pageCursors={state.pageCursors}
          nextCursor={state.nextCursor}
          loading={loading}
          onPrevious={() => run("previousPlatformAdminPanelsPage")}
          onNext={() => run("nextPlatformAdminPanelsPage")}
        />
      ) : null}
    </section>
  );
}

type RouteFormFields = {
  path: string;
  panelRef: string;
  title: string;
  section: string;
  order: number;
  icon: string | null;
  surface: AdminRouteSurface;
  requiredPermissions: string[];
};

function parsePermissions(text: string): string[] {
  return text
    .split(/[\n,]+/)
    .map((value) => value.trim())
    .filter(Boolean);
}

function routeFieldsFromData(data: AdminRouteData): RouteFormFields {
  return {
    path: data.path,
    panelRef: data.panelRef,
    title: data.title,
    section: data.section,
    order: data.order,
    icon: data.icon,
    surface: data.surface,
    requiredPermissions: [...data.requiredPermissions],
  };
}

function routeComparable(fields: RouteFormFields): string {
  return JSON.stringify({
    path: fields.path,
    panelRef: fields.panelRef,
    title: fields.title,
    section: fields.section,
    order: fields.order,
    icon: fields.icon,
    surface: fields.surface,
    requiredPermissions: fields.requiredPermissions,
  });
}

function RouteForm({
  props,
  item,
  panels,
}: Readonly<{
  props: AdminRoutesManagerProps;
  item: AdminRouteDto | null;
  panels: readonly AdminPanelDto[];
}>) {
  const { execute } = useActions();
  const executeRef = useRef(execute);
  executeRef.current = execute;
  const busy = Boolean(useStateValue(ADMIN_STATE.platformAdmin.busy));
  const panelReference = useStateValue(ADMIN_STATE.platformAdmin.panelReference) as
    | PlatformAdminPanelReferenceState
    | undefined;
  const ids = useId();
  const initial = item?.data;
  const [title, setTitle] = useState(initial?.title ?? "");
  const [path, setPath] = useState(initial?.path ?? "");
  const [panelRef, setPanelRef] = useState(initial?.panelRef ?? "");
  const [surface, setSurface] = useState<AdminRouteSurface>(initial?.surface ?? "platform");
  const [section, setSection] = useState(initial?.section ?? "");
  const [order, setOrder] = useState(initial ? String(initial.order) : "0");
  const [icon, setIcon] = useState(initial?.icon ?? "");
  const [permissionsText, setPermissionsText] = useState(
    initial?.requiredPermissions.join("\n") ?? "",
  );
  const [issues, setIssues] = useState<LocalIssue[]>([]);
  const [confirmingArchive, setConfirmingArchive] = useState(false);
  const archiveButtonRef = useRef<HTMLButtonElement | null>(null);

  const panelRefId = panelRef.trim();
  const listedPanel = panels.find((panel) => panel.id === panelRefId);
  const referencedPanel =
    listedPanel ?? (panelReference?.id === panelRefId ? panelReference.panel : null);
  const capability =
    referencedPanel &&
    referencedPanel.data.renderMode === "capability" &&
    referencedPanel.data.panelKey &&
    isRegisteredAdminPanelCapability(referencedPanel.data.panelKey)
      ? ADMIN_PANEL_CAPABILITIES[referencedPanel.data.panelKey]
      : null;
  const allowedSurfaces = capability ? (capability.surfaces as readonly AdminRouteSurface[]) : null;
  const needsPanelLookup =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(panelRefId) &&
    listedPanel === undefined &&
    panelReference?.id !== panelRefId;

  useEffect(() => {
    if (!needsPanelLookup) return;
    void executeRef.current({
      action: "loadPlatformAdminPanelReference",
      params: { id: panelRefId },
    });
  }, [needsPanelLookup, panelRefId]);
  useEffect(() => {
    if (allowedSurfaces && allowedSurfaces.length > 0 && !allowedSurfaces.includes(surface)) {
      setSurface(allowedSurfaces[0] ?? surface);
    }
  }, [allowedSurfaces, surface]);

  const fields: RouteFormFields = {
    path: path.trim(),
    panelRef: panelRef.trim(),
    title: title.trim(),
    section: section.trim(),
    order: order.trim() === "" ? Number.NaN : Number(order),
    icon: icon.trim() ? icon.trim() : null,
    surface,
    requiredPermissions: parsePermissions(permissionsText),
  };
  const dirty = item
    ? routeComparable(fields) !== routeComparable(routeFieldsFromData(item.data))
    : false;
  const isArchived = item?.status === "archived";
  const isSystem = item?.data.system === true;
  const fieldsDisabled = isArchived || busy;
  const hasIssue = (field: string) =>
    issues.some((issue) => issue.path === field || issue.path.startsWith(`${field}.`));
  const publishCurrent =
    item !== null && item.publishedRevision !== null && item.publishedRevision >= item.revision;
  const canPublish = item !== null && !isArchived && !busy && !dirty && !publishCurrent;
  const canArchive = item !== null && !isArchived && !isSystem && !busy && !dirty;

  const run = (action: FormAction, params: Record<string, unknown>) => {
    void execute({ action, params });
  };

  const save = () => {
    setIssues([]);
    setConfirmingArchive(false);
    if (item) {
      const parsed = adminRouteSaveSchema.safeParse({
        ...fields,
        expectedRevision: item.revision,
      });
      if (!parsed.success) {
        setIssues(issuesOf(parsed.error));
        return;
      }
      run("savePlatformAdminRoute", { id: item.id, ...parsed.data });
    } else {
      const parsed = adminRouteDraftSchema.safeParse(fields);
      if (!parsed.success) {
        setIssues(issuesOf(parsed.error));
        return;
      }
      run("createPlatformAdminRoute", parsed.data);
    }
  };
  const publish = () => {
    if (!item) return;
    setIssues([]);
    run("publishPlatformAdminRoute", { id: item.id, expectedRevision: item.revision });
  };
  const archive = () => {
    if (!item) return;
    setConfirmingArchive(false);
    run("archivePlatformAdminRoute", { id: item.id, expectedRevision: item.revision });
  };

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      {isArchived ? (
        <p className="rounded border border-border bg-muted/40 p-2 text-xs text-muted-foreground">
          {props.archivedLockedNote}
        </p>
      ) : null}
      {isSystem ? (
        <p className="rounded border border-border bg-muted/40 p-2 text-xs text-muted-foreground">
          {props.systemRouteLockedNote}
        </p>
      ) : null}
      <IssueList props={props} issues={issues} />
      <fieldset className="space-y-3" disabled={fieldsDisabled}>
        <legend className="text-sm font-semibold">{props.routeFieldsLegend}</legend>
        <Field id={`${ids}-title`} label={props.titleLabel}>
          <input
            id={`${ids}-title`}
            className={inputClass}
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder={props.titlePlaceholder}
            aria-invalid={hasIssue("title") || undefined}
          />
        </Field>
        <Field id={`${ids}-path`} label={props.pathLabel} hint={props.pathHint}>
          <input
            id={`${ids}-path`}
            className={inputClass}
            value={path}
            onChange={(event) => setPath(event.target.value)}
            placeholder={props.pathPlaceholder}
            disabled={isSystem || isArchived || busy}
            aria-invalid={hasIssue("path") || undefined}
            aria-describedby={`${ids}-path-hint`}
          />
        </Field>
        <Field id={`${ids}-panelRef`} label={props.panelRefLabel} hint={props.panelRefHint}>
          <input
            id={`${ids}-panelRef`}
            className={inputClass}
            value={panelRef}
            onChange={(event) => setPanelRef(event.target.value)}
            placeholder={props.panelRefPlaceholder}
            list={`${ids}-panels`}
            disabled={isSystem || isArchived || busy}
            aria-invalid={hasIssue("panelRef") || undefined}
            aria-describedby={`${ids}-panelRef-hint`}
          />
          <datalist id={`${ids}-panels`}>
            {panels.map((panel) => (
              <option key={panel.id} value={panel.id}>
                {panel.data.title}
              </option>
            ))}
          </datalist>
        </Field>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field
            id={`${ids}-surface`}
            label={props.surfaceLabel}
            hint={
              allowedSurfaces
                ? filled(props.capabilitySurfaceHint, {
                    surfaces: allowedSurfaces
                      .map((allowedSurface) => surfaceLabel(props, allowedSurface))
                      .join(", "),
                  })
                : null
            }
          >
            <select
              id={`${ids}-surface`}
              className={inputClass}
              value={surface}
              onChange={(event) => setSurface(event.target.value as AdminRouteSurface)}
              disabled={isSystem || isArchived || busy}
              aria-invalid={hasIssue("surface") || undefined}
              aria-describedby={allowedSurfaces ? `${ids}-surface-hint` : undefined}
            >
              {ROUTE_SURFACES.filter(
                (option) => !allowedSurfaces || allowedSurfaces.includes(option),
              ).map((option) => (
                <option key={option} value={option}>
                  {surfaceLabel(props, option)}
                </option>
              ))}
            </select>
          </Field>
          <Field id={`${ids}-section`} label={props.sectionLabel}>
            <input
              id={`${ids}-section`}
              className={inputClass}
              value={section}
              onChange={(event) => setSection(event.target.value)}
              placeholder={props.sectionPlaceholder}
              aria-invalid={hasIssue("section") || undefined}
            />
          </Field>
          <Field id={`${ids}-order`} label={props.orderLabel}>
            <input
              id={`${ids}-order`}
              className={inputClass}
              type="number"
              min={0}
              max={100000}
              step={1}
              value={order}
              onChange={(event) => setOrder(event.target.value)}
              aria-invalid={hasIssue("order") || undefined}
            />
          </Field>
          <Field id={`${ids}-icon`} label={props.iconLabel}>
            <input
              id={`${ids}-icon`}
              className={inputClass}
              value={icon}
              onChange={(event) => setIcon(event.target.value)}
              placeholder={props.iconPlaceholder}
              aria-invalid={hasIssue("icon") || undefined}
            />
          </Field>
        </div>
        <Field
          id={`${ids}-permissions`}
          label={props.permissionsLabel}
          hint={
            capability
              ? `${props.permissionsHint} ${filled(props.capabilityPermissionHint, {
                  permissions: capability.requiredPermissions.join(", "),
                })}`
              : props.permissionsHint
          }
        >
          <textarea
            id={`${ids}-permissions`}
            className={`${inputClass} min-h-[5rem] font-mono text-xs`}
            value={permissionsText}
            onChange={(event) => setPermissionsText(event.target.value)}
            placeholder={props.permissionsPlaceholder}
            disabled={isSystem || isArchived || busy}
            aria-invalid={hasIssue("requiredPermissions") || undefined}
            aria-describedby={`${ids}-permissions-hint`}
          />
        </Field>
      </fieldset>

      {item && dirty ? (
        <p className="text-xs text-muted-foreground">{props.unsavedChangesLabel}</p>
      ) : null}
      {dirty ? (
        <p className="text-xs text-muted-foreground">{props.unsavedBeforeLifecycleHint}</p>
      ) : null}
      {item && !dirty && !isArchived ? (
        <p className="text-xs text-muted-foreground">
          {publishCurrent
            ? props.publishCurrentHint
            : canPublish
              ? ""
              : props.publishRequiresSaveHint}
        </p>
      ) : null}
      {!item ? (
        <p className="text-xs text-muted-foreground">{props.createBeforePublishHint}</p>
      ) : null}
      {isSystem && item && !isArchived ? (
        <p className="text-xs text-muted-foreground">{props.systemRouteArchiveDisabledNote}</p>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <button type="submit" className={primaryButtonClass} disabled={isArchived || busy}>
          {busy ? props.savingLabel : props.saveDraftLabel}
        </button>
        <button type="button" className={buttonClass} disabled={!canPublish} onClick={publish}>
          {busy ? props.publishingLabel : props.publishLabel}
        </button>
        <button
          ref={archiveButtonRef}
          type="button"
          className={dangerButtonClass}
          disabled={!canArchive}
          onClick={() => setConfirmingArchive(true)}
        >
          {busy ? props.archivingLabel : props.archiveLabel}
        </button>
      </div>
      {confirmingArchive && item ? (
        <ArchiveConfirmDialog
          props={props}
          title={item.data.title}
          onConfirm={archive}
          onCancel={() => setConfirmingArchive(false)}
          triggerRef={archiveButtonRef}
        />
      ) : null}
    </form>
  );
}

type PanelSpec = NonNullable<AdminPanelData["spec"]>;
type PanelFieldValues = {
  title: string;
  description: string | null;
  renderMode: AdminPanelData["renderMode"];
  spec?: PanelSpec;
  panelKey?: string;
  contentRefs: string[];
};

function panelComparable(fields: PanelFieldValues): string {
  return JSON.stringify({
    title: fields.title,
    description: fields.description,
    renderMode: fields.renderMode,
    ...(fields.renderMode === "spec"
      ? { spec: fields.spec ?? null }
      : { panelKey: fields.panelKey ?? null }),
    contentRefs: fields.contentRefs,
  });
}

function parsePanelSpec(
  text: string,
  props: AdminRoutesManagerProps,
): { spec: PanelSpec | null; issues: LocalIssue[] } {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    return {
      spec: null,
      issues: [
        {
          path: "spec",
          message: filled(props.specParseErrorTemplate, {
            message: error instanceof Error ? error.message : String(error),
          }),
        },
      ],
    };
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return { spec: null, issues: [{ path: "spec", message: props.specObjectErrorLabel }] };
  }
  const parsed = adminPanelSpecSchema.safeParse(value);
  return parsed.success
    ? { spec: parsed.data, issues: [] }
    : { spec: null, issues: issuesOf(parsed.error) };
}

function PanelForm({
  props,
  item,
}: Readonly<{ props: AdminRoutesManagerProps; item: AdminPanelDto | null }>) {
  const { execute } = useActions();
  const busy = Boolean(useStateValue(ADMIN_STATE.platformAdmin.busy));
  const ids = useId();
  const initial = item?.data;
  const [title, setTitle] = useState(initial?.title ?? "");
  const [description, setDescription] = useState(initial?.description ?? "");
  const [renderMode, setRenderMode] = useState<AdminPanelData["renderMode"]>(
    initial?.renderMode ?? "spec",
  );
  const [panelKey, setPanelKey] = useState(initial?.panelKey ?? "");
  const [specText, setSpecText] = useState(
    initial?.renderMode === "spec" && initial.spec ? JSON.stringify(initial.spec, null, 2) : "",
  );
  const [issues, setIssues] = useState<LocalIssue[]>([]);
  const [confirmingArchive, setConfirmingArchive] = useState(false);
  const archiveButtonRef = useRef<HTMLButtonElement | null>(null);

  const capabilityOptions: string[] = [...ADMIN_PANEL_CAPABILITY_KEYS];
  if (initial?.panelKey && !capabilityOptions.includes(initial.panelKey)) {
    capabilityOptions.push(initial.panelKey);
  }
  const contentRefs = item?.data.contentRefs ?? [];
  const candidate = (): { fields: PanelFieldValues | null; issues: LocalIssue[] } => {
    const base = {
      title: title.trim(),
      description: description.trim() ? description.trim() : null,
      renderMode,
      contentRefs,
    };
    if (renderMode === "spec") {
      const parsedSpec = parsePanelSpec(specText, props);
      if (!parsedSpec.spec) return { fields: null, issues: parsedSpec.issues };
      return { fields: { ...base, spec: parsedSpec.spec }, issues: [] };
    }
    return { fields: { ...base, panelKey }, issues: [] };
  };

  const current = candidate();
  const dirty = item
    ? current.fields === null || panelComparable(current.fields) !== panelComparable(item.data)
    : false;
  const isArchived = item?.status === "archived";
  const fieldsDisabled = isArchived || busy;
  const hasIssue = (field: string) =>
    issues.some((issue) => issue.path === field || issue.path.startsWith(`${field}.`));
  const publishCurrent =
    item !== null && item.publishedRevision !== null && item.publishedRevision >= item.revision;
  const canPublish = item !== null && !isArchived && !busy && !dirty && !publishCurrent;
  const canArchive = item !== null && !isArchived && !busy && !dirty;

  const run = (action: FormAction, params: Record<string, unknown>) => {
    void execute({ action, params });
  };

  const save = () => {
    setIssues([]);
    setConfirmingArchive(false);
    const built = candidate();
    if (!built.fields) {
      setIssues(built.issues);
      return;
    }
    if (
      built.fields.renderMode === "capability" &&
      !isRegisteredAdminPanelCapability(built.fields.panelKey ?? "")
    ) {
      setIssues([{ path: "panelKey", message: props.panelKeyUnknownLabel }]);
      return;
    }
    if (item) {
      const parsed = adminPanelSaveSchema.safeParse({
        ...built.fields,
        expectedRevision: item.revision,
      });
      if (!parsed.success) {
        setIssues(issuesOf(parsed.error));
        return;
      }
      run("savePlatformAdminPanel", { id: item.id, ...parsed.data });
    } else {
      const parsed = adminPanelDraftSchema.safeParse(built.fields);
      if (!parsed.success) {
        setIssues(issuesOf(parsed.error));
        return;
      }
      run("createPlatformAdminPanel", parsed.data);
    }
  };
  const formatSpec = () => {
    const parsed = parsePanelSpec(specText, props);
    if (!parsed.spec) {
      setIssues(parsed.issues);
      return;
    }
    setIssues([]);
    setSpecText(JSON.stringify(parsed.spec, null, 2));
  };
  const publish = () => {
    if (!item) return;
    setIssues([]);
    run("publishPlatformAdminPanel", { id: item.id, expectedRevision: item.revision });
  };
  const archive = () => {
    if (!item) return;
    setConfirmingArchive(false);
    run("archivePlatformAdminPanel", { id: item.id, expectedRevision: item.revision });
  };

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      {isArchived ? (
        <p className="rounded border border-border bg-muted/40 p-2 text-xs text-muted-foreground">
          {props.archivedLockedNote}
        </p>
      ) : null}
      <IssueList props={props} issues={issues} />
      <fieldset className="space-y-3" disabled={fieldsDisabled}>
        <legend className="text-sm font-semibold">{props.panelFieldsLegend}</legend>
        <Field id={`${ids}-title`} label={props.titleLabel}>
          <input
            id={`${ids}-title`}
            className={inputClass}
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder={props.titlePlaceholder}
            aria-invalid={hasIssue("title") || undefined}
          />
        </Field>
        <Field id={`${ids}-description`} label={props.descriptionLabel}>
          <textarea
            id={`${ids}-description`}
            className={`${inputClass} min-h-[4rem]`}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            placeholder={props.descriptionPlaceholder}
            aria-invalid={hasIssue("description") || undefined}
          />
        </Field>
        <Field id={`${ids}-renderMode`} label={props.renderModeLabel}>
          <select
            id={`${ids}-renderMode`}
            className={inputClass}
            value={renderMode}
            onChange={(event) => {
              setRenderMode(event.target.value as AdminPanelData["renderMode"]);
              setIssues([]);
            }}
            aria-invalid={hasIssue("renderMode") || undefined}
          >
            <option value="spec">{props.renderModeSpecLabel}</option>
            <option value="capability">{props.renderModeCapabilityLabel}</option>
          </select>
        </Field>
        {renderMode === "capability" ? (
          <Field id={`${ids}-panelKey`} label={props.panelKeyLabel} hint={props.panelKeyHint}>
            <select
              id={`${ids}-panelKey`}
              className={inputClass}
              value={panelKey}
              onChange={(event) => setPanelKey(event.target.value)}
              aria-invalid={hasIssue("panelKey") || undefined}
              aria-describedby={`${ids}-panelKey-hint`}
            >
              <option value="">{props.panelKeyPlaceholder}</option>
              {capabilityOptions.map((key) => (
                <option key={key} value={key}>
                  {key}
                </option>
              ))}
            </select>
          </Field>
        ) : (
          <Field id={`${ids}-spec`} label={props.specJsonLabel} hint={props.specJsonHint}>
            <textarea
              id={`${ids}-spec`}
              className={`${inputClass} min-h-[12rem] font-mono text-xs`}
              value={specText}
              onChange={(event) => setSpecText(event.target.value)}
              placeholder={props.specJsonPlaceholder}
              spellCheck={false}
              aria-invalid={hasIssue("spec") || undefined}
              aria-describedby={`${ids}-spec-hint`}
            />
            <button type="button" className={`${buttonClass} mt-2`} onClick={formatSpec}>
              {props.formatSpecJsonLabel}
            </button>
          </Field>
        )}
        {item && contentRefs.length > 0 ? (
          <p className="text-xs text-muted-foreground">{props.contentRefsPreservedLabel}</p>
        ) : null}
      </fieldset>

      {item && dirty ? (
        <p className="text-xs text-muted-foreground">{props.unsavedChangesLabel}</p>
      ) : null}
      {dirty ? (
        <p className="text-xs text-muted-foreground">{props.unsavedBeforeLifecycleHint}</p>
      ) : null}
      {item && !dirty && !isArchived ? (
        <p className="text-xs text-muted-foreground">
          {publishCurrent ? props.publishCurrentHint : props.publishRequiresSaveHint}
        </p>
      ) : null}
      {!item ? (
        <p className="text-xs text-muted-foreground">{props.createBeforePublishHint}</p>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <button type="submit" className={primaryButtonClass} disabled={isArchived || busy}>
          {busy ? props.savingLabel : props.saveDraftLabel}
        </button>
        <button type="button" className={buttonClass} disabled={!canPublish} onClick={publish}>
          {busy ? props.publishingLabel : props.publishLabel}
        </button>
        <button
          ref={archiveButtonRef}
          type="button"
          className={dangerButtonClass}
          disabled={!canArchive}
          onClick={() => setConfirmingArchive(true)}
        >
          {busy ? props.archivingLabel : props.archiveLabel}
        </button>
      </div>
      {confirmingArchive && item ? (
        <ArchiveConfirmDialog
          props={props}
          title={item.data.title}
          onConfirm={archive}
          onCancel={() => setConfirmingArchive(false)}
          triggerRef={archiveButtonRef}
        />
      ) : null}
    </form>
  );
}

function formatPublishedAt(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

function VersionsPanel({
  props,
  selection,
}: Readonly<{ props: AdminRoutesManagerProps; selection: PlatformAdminSelection }>) {
  const { execute } = useActions();
  const executeRef = useRef(execute);
  executeRef.current = execute;
  const versions = useStateValue(ADMIN_STATE.platformAdmin.versions) as
    | PlatformAdminVersionsState
    | undefined;
  const [open, setOpen] = useState(false);
  const matching =
    versions && versions.kind === selection.kind && versions.id === selection.item.id
      ? versions
      : null;
  const run = (action: string, params?: Record<string, unknown>) => {
    void execute({ action, ...(params !== undefined ? { params } : {}) });
  };
  const load = () =>
    run("loadPlatformAdminVersions", { kind: selection.kind, id: selection.item.id });

  const loadedRevisionRef = useRef<string | null>(null);
  // Opening the panel loads page one; a publish while it is open changes the document's
  // revision, which refreshes the history without closing the panel.
  useEffect(() => {
    if (!open) {
      loadedRevisionRef.current = null;
      return;
    }
    const key = `${selection.kind}:${selection.item.id}:${selection.item.revision}`;
    if (loadedRevisionRef.current === key) return;
    loadedRevisionRef.current = key;
    void executeRef.current({
      action: "loadPlatformAdminVersions",
      params: { kind: selection.kind, id: selection.item.id },
    });
  }, [open, selection.kind, selection.item.id, selection.item.revision]);

  return (
    <section className="space-y-2 border-t border-border pt-4">
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className={buttonClass}
          aria-expanded={open}
          onClick={() => {
            const next = !open;
            setOpen(next);
          }}
        >
          {open ? props.hideVersionsLabel : props.versionsButtonLabel}
        </button>
        {open ? (
          <button
            type="button"
            className={buttonClass}
            onClick={load}
            disabled={Boolean(matching?.loading)}
          >
            {matching?.loading ? props.refreshingLabel : props.refreshLabel}
          </button>
        ) : null}
      </div>
      {open ? (
        <div className="space-y-2">
          <h3 className="text-sm font-semibold">{props.versionsTitle}</h3>
          <ErrorAlert props={props} error={matching?.error} onRetry={load} />
          {!matching || (matching.loading && matching.items.length === 0) ? (
            <p className="text-xs text-muted-foreground">{props.loadingVersionsLabel}</p>
          ) : null}
          {matching && !matching.loading && !matching.error && matching.items.length === 0 ? (
            <p className="text-xs text-muted-foreground">{props.versionsEmptyLabel}</p>
          ) : null}
          {matching && matching.items.length > 0 ? (
            <ul className="space-y-2 text-xs" aria-label={props.versionsListAriaLabel}>
              {matching.items.map((version) => (
                <li key={version.id} className="rounded border border-border p-2">
                  <div className="font-medium">
                    {filled(props.versionRevisionTemplate, { revision: version.revision })}
                  </div>
                  <div className="text-muted-foreground">
                    {filled(props.versionPublishedAtTemplate, {
                      time: formatPublishedAt(version.publishedAt),
                    })}
                  </div>
                  <div className="text-muted-foreground">
                    {version.publishedBy
                      ? filled(props.versionPublishedByTemplate, {
                          actor: version.publishedBy,
                        })
                      : props.versionPublishedByUnknownLabel}
                  </div>
                </li>
              ))}
            </ul>
          ) : null}
          {matching ? (
            <PagerControls
              props={props}
              pageCursors={matching.pageCursors}
              nextCursor={matching.nextCursor}
              loading={matching.loading}
              onPrevious={() => run("previousPlatformAdminVersionsPage")}
              onNext={() => run("nextPlatformAdminVersionsPage")}
            />
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

export function AdminRoutesManager({ props }: Readonly<ComponentCtx<AdminRoutesManagerProps>>) {
  const { execute } = useActions();
  useMountAction("loadPlatformAdminRoutes");
  useMountAction("loadPlatformAdminPanels");

  const routes = useStateValue(ADMIN_STATE.platformAdmin.routes) as RouteListState | undefined;
  const panels = useStateValue(ADMIN_STATE.platformAdmin.panels) as PanelListState | undefined;
  const selection = useStateValue(ADMIN_STATE.platformAdmin.selection) as
    | PlatformAdminSelection
    | null
    | undefined;
  const notice = useStateValue(ADMIN_STATE.platformAdmin.notice) as
    | PlatformAdminNotice
    | null
    | undefined;
  const mutationError = useStateValue(ADMIN_STATE.platformAdmin.error) as
    | PlatformAdminError
    | null
    | undefined;
  const busy = Boolean(useStateValue(ADMIN_STATE.platformAdmin.busy));
  const [tab, setTab] = useState<"routes" | "panels">("routes");
  const [creating, setCreating] = useState<"route" | "panel" | null>(null);
  const tabRefs = useRef<Record<"routes" | "panels", HTMLButtonElement | null>>({
    routes: null,
    panels: null,
  });
  const baseId = useId();

  useEffect(() => {
    if (selection) setCreating(null);
  }, [selection]);

  const run = (action: string, params?: Record<string, unknown>) => {
    void execute({ action, ...(params !== undefined ? { params } : {}) });
  };
  const openNew = (kind: "route" | "panel") => {
    run("clearPlatformAdminSelection");
    setCreating(kind);
  };
  const closeEditor = () => {
    setCreating(null);
    run("clearPlatformAdminSelection");
  };
  const selectTab = (next: "routes" | "panels") => {
    setTab(next);
  };
  const onTabKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (
      event.key !== "ArrowLeft" &&
      event.key !== "ArrowRight" &&
      event.key !== "Home" &&
      event.key !== "End"
    ) {
      return;
    }
    event.preventDefault();
    const order: Array<"routes" | "panels"> = ["routes", "panels"];
    const currentIndex = order.indexOf(tab);
    let next: "routes" | "panels" = tab;
    if (event.key === "Home") next = order[0] ?? "routes";
    else if (event.key === "End") next = order[1] ?? "panels";
    else {
      const delta = event.key === "ArrowRight" ? 1 : -1;
      next = order[(currentIndex + delta + order.length) % order.length] ?? tab;
    }
    selectTab(next);
    tabRefs.current[next]?.focus();
  };

  const selectedRoute = selection && selection.kind === "route" ? selection : null;
  const selectedPanel = selection && selection.kind === "panel" ? selection : null;
  const formKind = creating ?? (selection ? selection.kind : null);
  const routeItem =
    formKind === "route" ? (creating === "route" ? null : (selectedRoute?.item ?? null)) : null;
  const panelItem =
    formKind === "panel" ? (creating === "panel" ? null : (selectedPanel?.item ?? null)) : null;
  const editorTitle =
    formKind === "route"
      ? routeItem
        ? filled(props.editRouteTitleTemplate, { title: routeItem.data.title })
        : props.createRouteTitle
      : formKind === "panel"
        ? panelItem
          ? filled(props.editPanelTitleTemplate, { title: panelItem.data.title })
          : props.createPanelTitle
        : null;

  return (
    <section className="space-y-5">
      <header>
        <h1 className="text-lg font-semibold">{props.title}</h1>
        {props.description ? (
          <p className="text-sm text-muted-foreground">{props.description}</p>
        ) : null}
      </header>

      <div aria-live="polite" className="space-y-2">
        {busy ? <p className="text-sm text-muted-foreground">{props.busyLabel}</p> : null}
        {notice ? (
          <p role="status" className="text-sm text-foreground">
            {noticeText(props, notice)}
          </p>
        ) : null}
      </div>
      <ErrorAlert props={props} error={mutationError} />

      <div className="grid gap-6 xl:grid-cols-[minmax(0,2fr)_minmax(22rem,1fr)]">
        <div className="min-w-0 space-y-4">
          <div
            role="tablist"
            aria-label={props.tabsLabel}
            className="flex flex-wrap gap-2 border-b border-border pb-2"
          >
            <button
              ref={(node) => {
                tabRefs.current.routes = node;
              }}
              id={`${baseId}-tab-routes`}
              type="button"
              role="tab"
              aria-selected={tab === "routes"}
              aria-controls={`${baseId}-panel-routes`}
              tabIndex={tab === "routes" ? 0 : -1}
              className={tab === "routes" ? `${primaryButtonClass}` : buttonClass}
              onClick={() => selectTab("routes")}
              onKeyDown={onTabKeyDown}
            >
              {props.routesTabLabel}
            </button>
            <button
              ref={(node) => {
                tabRefs.current.panels = node;
              }}
              id={`${baseId}-tab-panels`}
              type="button"
              role="tab"
              aria-selected={tab === "panels"}
              aria-controls={`${baseId}-panel-panels`}
              tabIndex={tab === "panels" ? 0 : -1}
              className={tab === "panels" ? primaryButtonClass : buttonClass}
              onClick={() => selectTab("panels")}
              onKeyDown={onTabKeyDown}
            >
              {props.panelsTabLabel}
            </button>
          </div>
          <div className="flex flex-wrap gap-2">
            {tab === "routes" ? (
              <button type="button" className={primaryButtonClass} onClick={() => openNew("route")}>
                {props.newRouteLabel}
              </button>
            ) : (
              <button type="button" className={primaryButtonClass} onClick={() => openNew("panel")}>
                {props.newPanelLabel}
              </button>
            )}
          </div>
          <div
            id={`${baseId}-panel-routes`}
            role="tabpanel"
            aria-labelledby={`${baseId}-tab-routes`}
            hidden={tab !== "routes"}
          >
            {tab === "routes" ? <RoutesList props={props} state={routes} panels={panels} /> : null}
          </div>
          <div
            id={`${baseId}-panel-panels`}
            role="tabpanel"
            aria-labelledby={`${baseId}-tab-panels`}
            hidden={tab !== "panels"}
          >
            {tab === "panels" ? <PanelsList props={props} state={panels} /> : null}
          </div>
        </div>

        <aside className="min-w-0 space-y-4 rounded border border-border p-4">
          {formKind ? (
            <>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <h2 className="text-base font-semibold">{editorTitle}</h2>
                <button type="button" className={buttonClass} onClick={closeEditor}>
                  {props.closeEditorLabel}
                </button>
              </div>
              {formKind === "route" ? (
                <RouteForm
                  key={
                    routeItem ? `route:${routeItem.id}:revision:${routeItem.revision}` : "new:route"
                  }
                  props={props}
                  item={routeItem}
                  panels={panels?.items ?? []}
                />
              ) : (
                <PanelForm
                  key={
                    panelItem ? `panel:${panelItem.id}:revision:${panelItem.revision}` : "new:panel"
                  }
                  props={props}
                  item={panelItem}
                />
              )}
              {selection && !creating ? (
                <VersionsPanel
                  key={`${selection.kind}:${selection.item.id}:versions`}
                  props={props}
                  selection={selection}
                />
              ) : null}
            </>
          ) : (
            <p className="text-sm text-muted-foreground">{props.editorEmptyLabel}</p>
          )}
        </aside>
      </div>
    </section>
  );
}
