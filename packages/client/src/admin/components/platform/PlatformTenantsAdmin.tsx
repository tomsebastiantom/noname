import { useActions, useStateValue } from "@json-render/react";
import { PERMISSIONS } from "@noname/auth";
import {
  PLATFORM_INVITE_FAILED_NOTICE_TEMPLATE,
  PLATFORM_ONBOARDING_PATH,
  PLATFORM_REPAIR_TEMPLATES_FAILED_MESSAGE,
  PLATFORM_REPAIR_TEMPLATES_LABEL,
  PLATFORM_REPAIR_TEMPLATES_NOTICE_TEMPLATE,
  platformOnboardingLabels,
  siteDomainLabels,
  siteLocalesLabels,
} from "@noname/layout-defaults";
import { Fragment, useState } from "react";
import {
  PLATFORM_ERROR_CODES,
  PLATFORM_ROLLBACK_RESULT,
  type PlatformNotice,
  type PurgeSummary,
} from "../../../core/actions/platform";
import { ADMIN_STATE } from "../../../core/admin-state";
import { AdminPageActions } from "../shared/AdminPageSlots";
import { AdminListState } from "../shared/AdminListState";
import type { ComponentCtx } from "../../../core/components/types";
import { manifestAllowsPermission, useAdminManifest } from "../../../platform/admin-manifest";
import { SiteDomainForm } from "../settings/SiteDomainForm";
import { SiteLocalesForm } from "../settings/SiteLocalesForm";

/**
 * Platform operator console — tenant inventory, provisioning and release actions.
 *
 * This is a **catalog component**: it owns layout and interaction only. Data arrives through `$state` written by
 * action handlers (`core/actions/platform.ts`), and every request is an `execute(...)` call — never a `fetch` here
 * (spec-driven-ui checklist). Copy that belongs to the product lives in the layout document's props.
 */
type TenantRow = { orgId: string; slug: string; status: string; plan: string | null };
type RowState = { provisioning: string; verdict: string; purge: PurgeSummary };
type HistoryEvent = {
  action: string;
  recordedAt: string;
  metadata?: { to?: string; from?: string };
};

export type PlatformTenantsAdminProps =
  import("@noname/catalog").AdminComponentProps<"PlatformTenantsAdmin">;

function filled(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in values ? String(values[key]) : match,
  );
}

function noticeText(props: PlatformTenantsAdminProps, notice: PlatformNotice): string {
  switch (notice.kind) {
    case "backfill":
      return filled(props.backfillNoticeTemplate, {
        examined: notice.examined,
        created: notice.created,
      });
    case "notificationTemplatesProgress":
    case "notificationTemplatesRepaired":
      return filled(
        props.repairTemplatesNoticeTemplate ?? PLATFORM_REPAIR_TEMPLATES_NOTICE_TEMPLATE,
        {
          examined: notice.examined,
          skipped: notice.skipped,
          ensured: notice.ensured,
          failed: notice.failed,
          noRecord: notice.noRecord,
        },
      );
    case "invited": {
      const invited = filled(props.invitedNoticeTemplate, { email: notice.email });
      // `emailQueued` is accepted/enqueued, never proof of delivery; absent = no mail was attempted
      // on this call (so the plain invited sentence is the whole claim).
      if (notice.emailQueued === true) {
        return `${invited} ${
          props.inviteEmailQueuedMessage ?? platformOnboardingLabels.inviteEmailQueuedLabel
        }`;
      }
      if (notice.emailQueued === false) {
        return `${invited} ${
          props.inviteEmailNotQueuedMessage ?? platformOnboardingLabels.inviteEmailNotQueuedMessage
        }`;
      }
      return invited;
    }
    case "inviteFailed":
      // A console-specific fallback: this is an existing tenant, so the onboarding "still created"
      // sentence would be wrong (and the seed's full sentence is used whenever the panel has it).
      return filled(props.inviteFailedNoticeTemplate ?? PLATFORM_INVITE_FAILED_NOTICE_TEMPLATE, {
        email: notice.email,
      });
    case "acknowledged":
      return props.acknowledgedNotice;
    case "releaseIdRequired":
      return props.releaseIdRequiredNotice;
    case "deleted":
      return props.deletedNotice;
    case "purged":
      return props.purgedNotice;
  }
}

function errorText(props: PlatformTenantsAdminProps, error: string | null): string | null {
  switch (error) {
    case null:
      return null;
    case PLATFORM_ERROR_CODES.loadTenants:
      return props.loadFailedMessage;
    case PLATFORM_ERROR_CODES.backfill:
      return props.backfillFailedMessage;
    case PLATFORM_ERROR_CODES.repairTemplates:
      return props.repairTemplatesFailedMessage ?? PLATFORM_REPAIR_TEMPLATES_FAILED_MESSAGE;
    case PLATFORM_ERROR_CODES.invite:
      return props.inviteFailedMessage;
    case PLATFORM_ERROR_CODES.acknowledge:
      return props.acknowledgeFailedMessage;
    case PLATFORM_ERROR_CODES.promote:
      return props.promoteFailedMessage;
    case PLATFORM_ERROR_CODES.delete:
      return props.deleteFailedMessage;
    case PLATFORM_ERROR_CODES.purge:
      return props.purgeFailedMessage;
    case PLATFORM_ERROR_CODES.rollback:
      return props.rollbackFailedMessage;
    case PLATFORM_ERROR_CODES.history:
      return props.historyFailedMessage;
    default:
      return error;
  }
}

function purgeText(props: PlatformTenantsAdminProps, purge: PurgeSummary): string {
  switch (purge.kind) {
    case "none":
      return props.purgeNoneLabel;
    case "done":
      return props.purgeDoneLabel;
    case "inProgress":
      return props.purgeInProgressLabel;
    case "stuck":
      return filled(purge.lastError ? props.purgeStuckErrorTemplate : props.purgeStuckTemplate, {
        step: purge.step,
        status: purge.status,
        error: purge.lastError ?? "",
      });
  }
}

/** `?tenant=<orgId>` opens that tenant's Languages disclosure once the row is loaded. */
function tenantFromLocation(): string | null {
  if (typeof window === "undefined") return null;
  const tenant = new URLSearchParams(window.location.search).get("tenant");
  return tenant?.trim() ? tenant.trim() : null;
}

type ManifestWithSiteLocalesLabels = {
  adminLanguage?: { siteLocalesLabels?: Record<string, string> };
};

/**
 * The resolved `admin_site_locales` label props from the signed-in manifest's optional
 * `adminLanguage.siteLocalesLabels` field (both surfaces; merged over the shipped `siteLocalesLabels`
 * constants). Constants remain the fallback for an older server/manifest or a missing field, so the
 * platform Languages disclosure is localized by the same pack as the tenant Languages panel.
 */
export function siteLocalesLabelsFromManifest(manifest: unknown): typeof siteLocalesLabels {
  const raw = (manifest as ManifestWithSiteLocalesLabels | null | undefined)?.adminLanguage
    ?.siteLocalesLabels;
  if (!raw || typeof raw !== "object") return siteLocalesLabels;
  const localized: Record<string, string> = {};
  for (const key of Object.keys(siteLocalesLabels)) {
    const value = raw[key];
    if (typeof value === "string" && value.trim()) localized[key] = value;
  }
  return { ...siteLocalesLabels, ...localized };
}

export function PlatformTenantsAdmin({ props }: Readonly<ComponentCtx<PlatformTenantsAdminProps>>) {
  const { execute } = useActions();
  const adminManifest = useAdminManifest();
  const canManagePlatform = manifestAllowsPermission(
    adminManifest.manifest,
    PERMISSIONS.RELEASES_PLATFORM_WRITE,
  );
  const siteLocales = siteLocalesLabelsFromManifest(adminManifest.manifest);
  const tenants = useStateValue(ADMIN_STATE.platform.tenants) as TenantRow[] | null;
  const rows = (useStateValue(ADMIN_STATE.platform.rows) as Record<string, RowState> | null) ?? {};
  const loading = useStateValue(ADMIN_STATE.platform.loading) as boolean | null;
  const error = errorText(props, useStateValue(ADMIN_STATE.platform.error) as string | null);
  const listError = errorText(
    props,
    useStateValue(ADMIN_STATE.platform.listError) as string | null,
  );
  const notice = useStateValue(ADMIN_STATE.platform.notice) as PlatformNotice | null;
  const promoteResult = useStateValue(ADMIN_STATE.platform.promoteResult) as string | null;
  const history = useStateValue(ADMIN_STATE.platform.history) as HistoryEvent[] | null;
  const historyOrgId = useStateValue(ADMIN_STATE.platform.historyOrgId) as string | null;

  const [releaseId, setReleaseId] = useState("");
  const [emails, setEmails] = useState<Record<string, string>>({});
  const [domainOrgId, setDomainOrgId] = useState<string | null>(null);
  const [localesOrgId, setLocalesOrgId] = useState<string | null>(tenantFromLocation);

  const run = (action: string, params?: Record<string, unknown>) =>
    void execute({ action, ...(params ? { params } : {}) });
  const displayNotice = notice ? noticeText(props, notice) : null;
  const displayPromoteResult =
    promoteResult === PLATFORM_ROLLBACK_RESULT ? props.rolledBackLabel : promoteResult;

  return (
    <section className="space-y-5">
      <AdminPageActions>
        {canManagePlatform ? (
          <>
            {/* Onboarding is the only create path: a tenant cannot be created without a default language. */}
            <a
              className="rounded border border-border px-3 py-1 text-sm"
              href={props.onboardingHref ?? PLATFORM_ONBOARDING_PATH}
            >
              {props.onboardingLinkLabel ?? platformOnboardingLabels.title}
            </a>
            <label className="text-sm">
              <span className="block text-muted-foreground">{props.releaseIdLabel}</span>
              <input
                className="rounded border border-border px-2 py-1"
                value={releaseId}
                onChange={(event) => setReleaseId(event.target.value)}
                placeholder={props.releaseIdPlaceholder}
              />
            </label>
            <button
              type="button"
              className="text-sm underline"
              onClick={() => run("backfillPlatformTenants")}
            >
              {props.backfillLabel}
            </button>
            <button
              type="button"
              className="text-sm underline"
              onClick={() => run("repairPlatformNotificationTemplates")}
            >
              {props.repairTemplatesLabel ?? PLATFORM_REPAIR_TEMPLATES_LABEL}
            </button>
          </>
        ) : null}
        <button
          type="button"
          className="text-sm underline"
          onClick={() => run("loadPlatformTenants")}
        >
          {loading ? props.refreshingLabel : props.refreshLabel}
        </button>
      </AdminPageActions>

      {displayNotice ? <p className="text-sm text-muted-foreground">{displayNotice}</p> : null}
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
      <AdminListState
        loading={Boolean(loading)}
        error={listError}
        itemCount={(tenants ?? []).filter((tenant) => tenant.status !== "deleted").length}
        loadingLabel={props.loadingLabel}
        retryLabel={props.retryLabel}
        onRetry={() => run("loadPlatformTenants")}
        emptyMessage={props.emptyLabel}
      >
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left">
              <th className="py-1">{props.slugColumnHeader}</th>
              <th className="py-1">{props.statusColumnHeader}</th>
              <th className="py-1">{props.provisioningColumnHeader}</th>
              <th className="py-1">{props.purgeColumnHeader}</th>
              <th className="py-1">{props.verdictColumnHeader}</th>
              <th className="py-1">{props.releaseColumnHeader}</th>
              <th className="py-1">{props.inviteAdminColumnHeader}</th>
            </tr>
          </thead>
          <tbody>
            {(tenants ?? [])
              // Retired tenants stay hidden: the "show retired" toggle this filter was written for was never
              // wired to any control, so the flag was always false. Add the control before relaxing the filter.
              .filter((tenant) => tenant.status !== "deleted")
              .map((tenant) => {
                const state = rows[tenant.orgId];
                return (
                  <Fragment key={tenant.orgId}>
                    <tr className="border-t border-border align-top">
                      <td className="py-1">{tenant.slug}</td>
                      <td className="py-1">{tenant.status}</td>
                      <td className="py-1">{state?.provisioning ?? props.pendingValueLabel}</td>
                      <td className="py-1">
                        {/* Where a purge stopped, or none/done (SRV-ID-07) — the operator-facing half of the saga. */}
                        {state?.purge ? purgeText(props, state.purge) : props.pendingValueLabel}
                      </td>
                      <td className="py-1">
                        {state?.verdict ?? props.pendingValueLabel}
                        {canManagePlatform && state?.verdict === "unverified" ? (
                          <button
                            type="button"
                            className="ml-2 text-xs underline"
                            onClick={() => {
                              const reason = window.prompt(props.ackPrompt);
                              if (reason) run("ackPlatformTenant", { orgId: tenant.orgId, reason });
                            }}
                          >
                            {props.acknowledgeLabel}
                          </button>
                        ) : null}
                      </td>
                      <td className="py-1">
                        {canManagePlatform ? (
                          <>
                            <button
                              type="button"
                              className="text-xs underline"
                              onClick={() =>
                                run("promotePlatformTenant", { orgId: tenant.orgId, releaseId })
                              }
                            >
                              {props.promoteLabel}
                            </button>
                            <button
                              type="button"
                              className="ml-2 text-xs underline"
                              onClick={() => run("rollbackPlatformTenant", { orgId: tenant.orgId })}
                            >
                              {props.rollbackLabel}
                            </button>
                          </>
                        ) : null}
                        <button
                          type="button"
                          className="ml-2 text-xs underline"
                          onClick={() => run("loadPlatformTenantHistory", { orgId: tenant.orgId })}
                        >
                          {props.historyLabel}
                        </button>
                        {canManagePlatform ? (
                          <>
                            <button
                              type="button"
                              className="ml-2 text-xs underline"
                              onClick={() =>
                                setDomainOrgId(domainOrgId === tenant.orgId ? null : tenant.orgId)
                              }
                            >
                              {props.domainLabel}
                            </button>
                            <button
                              type="button"
                              className="ml-2 text-xs underline"
                              aria-expanded={localesOrgId === tenant.orgId}
                              aria-controls={`tenant-locales-${tenant.orgId}`}
                              onClick={() =>
                                setLocalesOrgId(localesOrgId === tenant.orgId ? null : tenant.orgId)
                              }
                            >
                              {props.languagesLabel ?? siteLocales.title}
                            </button>
                            {tenant.status === "deleted" ? (
                              <button
                                type="button"
                                className="ml-2 text-xs underline"
                                onClick={() =>
                                  run("purgePlatformTenant", {
                                    orgId: tenant.orgId,
                                    confirmMessage: props.purgeConfirmMessage,
                                  })
                                }
                              >
                                {props.purgeLabel}
                              </button>
                            ) : (
                              <button
                                type="button"
                                className="ml-2 text-xs underline"
                                onClick={() => run("deletePlatformTenant", { orgId: tenant.orgId })}
                              >
                                {props.deleteLabel}
                              </button>
                            )}
                          </>
                        ) : null}
                        {displayPromoteResult ? (
                          <span className="ml-2 text-xs text-muted-foreground">
                            {displayPromoteResult}
                          </span>
                        ) : null}
                      </td>
                      <td className="py-1">
                        {canManagePlatform ? (
                          <span className="flex gap-1">
                            <input
                              className="w-44 rounded border border-border px-1 py-0.5 text-xs"
                              placeholder={props.inviteEmailPlaceholder}
                              value={emails[tenant.orgId] ?? ""}
                              onChange={(event) =>
                                setEmails((prev) => ({
                                  ...prev,
                                  [tenant.orgId]: event.target.value,
                                }))
                              }
                            />
                            <button
                              type="button"
                              className="text-xs underline"
                              onClick={() => {
                                const email = (emails[tenant.orgId] ?? "").trim();
                                if (email)
                                  run("invitePlatformTenant", { orgId: tenant.orgId, email });
                              }}
                            >
                              {props.inviteLabel}
                            </button>
                          </span>
                        ) : null}
                      </td>
                    </tr>
                    {canManagePlatform && domainOrgId === tenant.orgId ? (
                      <tr className="border-t border-border">
                        <td colSpan={7} className="py-2">
                          <SiteDomainForm
                            props={{ ...siteDomainLabels, orgId: tenant.orgId }}
                            emit={() => undefined}
                          />
                        </td>
                      </tr>
                    ) : null}
                    {canManagePlatform && localesOrgId === tenant.orgId ? (
                      <tr id={`tenant-locales-${tenant.orgId}`} className="border-t border-border">
                        <td colSpan={7} className="py-2">
                          <SiteLocalesForm
                            props={{ ...siteLocales, orgId: tenant.orgId }}
                            emit={() => undefined}
                          />
                        </td>
                      </tr>
                    ) : null}
                  </Fragment>
                );
              })}
          </tbody>
        </table>
      </AdminListState>

      {history && history.length > 0 ? (
        <section className="space-y-1">
          <h2 className="text-sm font-semibold">
            {props.releaseHistoryTitleTemplate.replace("{orgId}", historyOrgId ?? "")}
          </h2>
          <ul className="text-xs text-muted-foreground">
            {history.map((event, index) => (
              <li
                // biome-ignore lint/suspicious/noArrayIndexKey: history rows carry no id and two events can share a timestamp, so the index is the only stable tie-breaker; the list is append-only.
                key={`${event.recordedAt}-${index}`}
              >
                {event.recordedAt} · {event.action}
                {event.metadata?.to ? ` → ${event.metadata.to}` : ""}
                {event.metadata?.from
                  ? props.historyFromTemplate.replace("{from}", event.metadata.from)
                  : ""}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </section>
  );
}
