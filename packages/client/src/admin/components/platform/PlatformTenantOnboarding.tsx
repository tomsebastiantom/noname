import { useActions, useStateStore, useStateValue } from "@json-render/react";
import { PERMISSIONS } from "@noname/auth";
import type { ProvisioningRecordDto } from "@noname/contracts";
import { SITE_LOCALES, siteLocaleAutonym } from "@noname/documents";
import {
  PLATFORM_TENANT_LANGUAGES_HREF_TEMPLATE,
  PLATFORM_TENANT_LIST_PATH,
  platformOnboardingLabels,
} from "@noname/layout-defaults";
import { type FormEvent, useId, useRef, useState } from "react";
import { useAdminSession } from "../../../auth/admin-access";
import {
  PLATFORM_ERROR_CODES,
  type PlatformOnboardingResult,
} from "../../../core/actions/platform";
import { ADMIN_STATE } from "../../../core/admin-state";
import type { ComponentCtx } from "../../../core/components/types";
import { manifestAllowsPermission, useAdminManifest } from "../../../platform/admin-manifest";

/**
 * Platform-operator tenant onboarding — the **only** platform create path (`/admin/platform/onboarding`).
 *
 * The form requires a tenant slug and an explicit default site language (all supported locales from
 * the shared registry, autonyms; never admin-pack filtered); the first-admin email is optional. The
 * create action returns `{orgId, state, steps, invite?}` — the panel shows that typed result, links to
 * the tenant list and to the tenant's Languages disclosure (`/admin/platform?tenant=<orgId>`), and
 * never creates a tenant without the default (the action refuses an incomplete request as well).
 *
 * This is a catalog component: data arrives through `$state` written by `core/actions/platform.ts`,
 * requests go through `execute(...)`, and all copy is flat props from the layout seed.
 */
export type PlatformTenantOnboardingProps =
  import("@noname/catalog").AdminComponentProps<"PlatformTenantOnboarding">;

function filled(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in values ? String(values[key]) : match,
  );
}

function stateText(props: PlatformTenantOnboardingProps, state: string): string {
  switch (state) {
    case "pending":
      return props.statePendingLabel;
    case "in_progress":
      return props.stateInProgressLabel;
    case "ready":
      return props.stateReadyLabel;
    case "failed":
      return props.stateFailedLabel;
    default:
      return state;
  }
}

function stepStatusText(props: PlatformTenantOnboardingProps, status: string): string {
  switch (status) {
    case "pending":
      return props.stepPendingLabel;
    case "done":
      return props.stepDoneLabel;
    case "failed":
      return props.stepFailedLabel;
    case "unknown":
      return props.stepUnknownLabel;
    default:
      return status;
  }
}

const STEP_LABELS: ReadonlyArray<{
  key: string;
  label: keyof typeof platformOnboardingLabels;
}> = [
  { key: "directory", label: "stepDirectoryLabel" },
  { key: "identity", label: "stepIdentityLabel" },
  { key: "eval_account", label: "stepEvalAccountLabel" },
  { key: "layouts", label: "stepLayoutsLabel" },
  { key: "site_locale", label: "stepSiteLocaleLabel" },
  { key: "notification_templates", label: "stepNotificationTemplatesLabel" },
  { key: "invite", label: "stepInviteLabel" },
];

let submissionSequence = 0;

/**
 * A stable key for one submission attempt: retrying the same fields reuses it (an idempotent replay
 * rather than a second tenant), while a new attempt/after a landed result gets a fresh unique key.
 */
function nextSubmissionKey(slug: string): string {
  submissionSequence += 1;
  return `onboarding:${slug}:${Date.now().toString(36)}:${submissionSequence}`;
}

/** Known provisioning steps get their layout label; an unknown future key still renders honestly. */
function stepLabel(props: PlatformTenantOnboardingProps, key: string): string {
  const found = STEP_LABELS.find((entry) => entry.key === key);
  if (!found) return key;
  const label = props[found.label];
  // `stepNotificationTemplatesLabel` is optional (old published panels do not carry it): use the layout-default
  // label rather than the raw step key. The other step labels are required, so their fallback is unreachable.
  return typeof label === "string" && label
    ? label
    : (platformOnboardingLabels[found.label] ?? key);
}

const BASE_STEP_KEYS = [
  "directory",
  "identity",
  "eval_account",
  "layouts",
  "site_locale",
  "notification_templates",
] as const;

/**
 * Canonical step order (`directory, identity, eval_account, layouts, site_locale, notification_templates`,
 * then `invite`):
 * a step absent from the record still renders as pending, and an unknown future step is appended
 * after the known ones rather than dropped.
 *
 * The `invite` row is only rendered when an invite actually exists (a recorded `steps.invite` or an
 * `invite` result from the create): a tenant onboarded without an invitee must not show
 * "Inviting the first admin — Waiting". When the record has no invite step but the create carries an
 * invite result, its outcome (invited → done, failed → failed) is the honest status.
 */
function orderedSteps(
  steps: PlatformOnboardingResult["steps"],
  invite: PlatformOnboardingResult["invite"],
): Array<{ name: string; status: string }> {
  const knownKeys = new Set<string>([...BASE_STEP_KEYS, "invite"]);
  const base = BASE_STEP_KEYS.map((name) => ({
    name,
    status: steps[name]?.status ?? "pending",
  }));
  const inviteStep = steps.invite
    ? [{ name: "invite", status: steps.invite.status }]
    : invite
      ? [{ name: "invite", status: invite.status === "failed" ? "failed" : "done" }]
      : [];
  return [
    ...base,
    ...inviteStep,
    ...Object.entries(steps)
      .filter(([name]) => !knownKeys.has(name))
      .map(([name, step]) => ({ name, status: step.status })),
  ];
}

function errorText(props: PlatformTenantOnboardingProps, error: string | null): string | null {
  switch (error) {
    case null:
      return null;
    case PLATFORM_ERROR_CODES.create:
      return props.createFailedMessage;
    case PLATFORM_ERROR_CODES.invalidOnboarding:
      return props.requiredFieldsMessage;
    default:
      // A server message (e.g. slug taken) is more specific than the panel's fallback copy.
      return error;
  }
}

export function PlatformTenantOnboarding({
  props,
}: Readonly<ComponentCtx<PlatformTenantOnboardingProps>>) {
  const { execute } = useActions();
  const store = useStateStore();
  const storeRef = useRef(store);
  storeRef.current = store;
  const adminManifest = useAdminManifest();
  const { session } = useAdminSession();
  const operatorEmail = session?.email?.trim().toLowerCase() ?? "";
  const canCreate = manifestAllowsPermission(
    adminManifest.manifest,
    PERMISSIONS.RELEASES_PLATFORM_WRITE,
  );
  const idPrefix = useId();

  const createResult = useStateValue(ADMIN_STATE.platformOnboarding.result) as
    | PlatformOnboardingResult
    | null
    | undefined;
  const refreshed = useStateValue(ADMIN_STATE.platformOnboarding.refreshed) as
    | ProvisioningRecordDto
    | null
    | undefined;
  const refreshing =
    (useStateValue(ADMIN_STATE.platformOnboarding.refreshing) as boolean | undefined) ?? false;
  const refreshErrorState = useStateValue(ADMIN_STATE.platformOnboarding.refreshError) as
    | string
    | null
    | undefined;
  const loading =
    (useStateValue(ADMIN_STATE.platformOnboarding.loading) as boolean | undefined) ?? false;
  const errorState = useStateValue(ADMIN_STATE.platformOnboarding.error) as
    | string
    | null
    | undefined;

  const [slug, setSlug] = useState("");
  const [defaultLocale, setDefaultLocale] = useState("");
  const [inviteeEmail, setInviteeEmail] = useState("");
  const [validation, setValidation] = useState<string | null>(null);
  const attemptRef = useRef<{ signature: string; key: string } | null>(null);

  const displayError = validation ?? errorText(props, errorState ?? null);
  /**
   * The result shown is the create result overlaid with the latest "Refresh status" provisioning
   * read (when there is one): state/steps/slug/confirmed default come from the refresh, while the
   * create's invite result and submitted-default fallback are preserved. A refresh failure keeps the
   * previous overlay and is reported separately.
   */
  const result: PlatformOnboardingResult | null = createResult
    ? refreshed
      ? {
          ...createResult,
          orgId: refreshed.orgId || createResult.orgId,
          state: refreshed.state,
          steps: refreshed.steps,
          slug: refreshed.slug || createResult.slug,
          defaultLocale:
            typeof refreshed.defaultLocale === "string" && refreshed.defaultLocale.trim()
              ? refreshed.defaultLocale
              : createResult.defaultLocale,
          defaultLocaleConfirmed:
            typeof refreshed.defaultLocale === "string" && refreshed.defaultLocale.trim() !== "",
          provisioningReadFailed: false,
        }
      : createResult
    : null;
  const refreshErrorText =
    refreshErrorState === null || refreshErrorState === undefined
      ? null
      : refreshErrorState === PLATFORM_ERROR_CODES.refresh
        ? props.refreshFailedMessage
        : refreshErrorState;
  // `emailQueued` is accepted/enqueued, never proof of delivery; absent = no mail was attempted on
  // this call, so make no mail claim beyond the invite status.
  const inviteQueued = result?.invite?.emailQueued;
  // Behavior paths are optional props with constants so an older/partial panel can never break the
  // links (and a label pack never carries them).
  const tenantListHref = props.tenantListHref ?? PLATFORM_TENANT_LIST_PATH;
  const tenantLanguagesHrefTemplate =
    props.tenantLanguagesHrefTemplate ?? PLATFORM_TENANT_LANGUAGES_HREF_TEMPLATE;
  const tenantListLinkLabel =
    props.tenantListLinkLabel ?? platformOnboardingLabels.tenantListLinkLabel;
  const tenantLanguagesLinkLabel =
    props.tenantLanguagesLinkLabel ?? platformOnboardingLabels.tenantLanguagesLinkLabel;

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setValidation(null);
    if (!canCreate) return;
    const trimmedSlug = slug.trim().toLowerCase();
    const selectedLocale = defaultLocale.trim();
    if (!trimmedSlug) {
      setValidation(props.slugRequired);
      return;
    }
    if (!selectedLocale) {
      setValidation(props.defaultLocaleRequired);
      return;
    }
    const email = inviteeEmail.trim();
    // `noValidate` means the browser no longer blocks a malformed optional email; check it here so
    // the operator gets the field copy instead of a server shape error (the server still validates).
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setValidation(props.firstAdminEmailInvalidMessage);
      return;
    }
    // Best-effort client mirror of the server's self-invite refusal (D18): the invitee is someone
    // else, not the operator. The server remains the authority (it resolves the operator email too).
    if (email && operatorEmail && email.toLowerCase() === operatorEmail) {
      setValidation(props.firstAdminEmailSelfMessage);
      return;
    }
    const signature = [trimmedSlug, selectedLocale, email.toLowerCase()].join("|");
    const attempt =
      attemptRef.current?.signature === signature
        ? attemptRef.current
        : { signature, key: nextSubmissionKey(trimmedSlug) };
    attemptRef.current = attempt;
    await execute({
      action: "createPlatformTenant",
      params: {
        slug: trimmedSlug,
        defaultLocale: selectedLocale,
        idempotencyKey: attempt.key,
        ...(email ? { inviteeEmail: email } : {}),
      },
    });
    const outcomeError = storeRef.current.get(ADMIN_STATE.platformOnboarding.error);
    const outcomeResult = storeRef.current.get(ADMIN_STATE.platformOnboarding.result);
    // Only clear the form when the create actually landed; a refusal keeps the inputs for a fix.
    if (!outcomeError && outcomeResult) {
      // A landed result closes the attempt: the next submission gets a fresh key.
      attemptRef.current = null;
      setSlug("");
      setDefaultLocale("");
      setInviteeEmail("");
    }
  }

  return (
    <section className="space-y-5">
      <header>
        <h1 className="text-lg font-semibold">{props.title}</h1>
        {props.description ? (
          <p className="text-sm text-muted-foreground">{props.description}</p>
        ) : null}
      </header>

      {!canCreate ? (
        <p role="alert" className="text-sm text-destructive">
          {props.noPermissionMessage}
        </p>
      ) : null}

      {/* noValidate: our per-field role="alert" copy must render instead of a native required bubble. */}
      <form className="max-w-2xl space-y-4" onSubmit={onSubmit} noValidate>
        <div className="space-y-1">
          <label className="text-sm font-medium" htmlFor={`${idPrefix}-slug`}>
            {props.slugLabel}
          </label>
          <input
            id={`${idPrefix}-slug`}
            className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
            value={slug}
            required
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            disabled={loading || !canCreate}
            placeholder={props.slugPlaceholder}
            aria-describedby={`${idPrefix}-slug-hint`}
            onChange={(event) => {
              setSlug(event.target.value.toLowerCase());
              setValidation(null);
            }}
          />
          <p id={`${idPrefix}-slug-hint`} className="text-xs text-muted-foreground">
            {props.slugHint}
          </p>
        </div>

        <div className="space-y-1">
          <label className="text-sm font-medium" htmlFor={`${idPrefix}-default-locale`}>
            {props.defaultLocaleLabel}
          </label>
          <select
            id={`${idPrefix}-default-locale`}
            className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
            value={defaultLocale}
            required
            disabled={loading || !canCreate}
            aria-describedby={`${idPrefix}-default-locale-hint`}
            onChange={(event) => {
              setDefaultLocale(event.target.value);
              setValidation(null);
            }}
          >
            <option value="">{props.defaultLocalePlaceholder}</option>
            {SITE_LOCALES.map((locale) => (
              <option key={locale.tag} value={locale.tag}>
                {locale.autonym}
              </option>
            ))}
          </select>
          <p id={`${idPrefix}-default-locale-hint`} className="text-xs text-muted-foreground">
            {props.defaultLocaleHint}
          </p>
        </div>

        <div className="space-y-1">
          <label className="text-sm font-medium" htmlFor={`${idPrefix}-invitee`}>
            {props.firstAdminEmailLabel}
          </label>
          <input
            id={`${idPrefix}-invitee`}
            type="email"
            className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
            value={inviteeEmail}
            autoComplete="email"
            disabled={loading || !canCreate}
            placeholder={props.firstAdminEmailPlaceholder}
            aria-describedby={`${idPrefix}-invitee-hint`}
            onChange={(event) => {
              setInviteeEmail(event.target.value);
              setValidation(null);
            }}
          />
          <p id={`${idPrefix}-invitee-hint`} className="text-xs text-muted-foreground">
            {props.firstAdminEmailHint}
          </p>
        </div>

        {displayError ? (
          <p role="alert" className="text-sm text-destructive">
            {displayError}
          </p>
        ) : null}

        <button
          type="submit"
          className="rounded border border-border px-3 py-1 text-sm"
          disabled={loading || !canCreate}
        >
          {loading ? props.creatingLabel : props.createLabel}
        </button>
      </form>

      {result ? (
        <section
          className="max-w-2xl space-y-3 rounded-md border border-border p-4"
          aria-labelledby={`${idPrefix}-result`}
        >
          <h2 id={`${idPrefix}-result`} className="text-sm font-semibold">
            {props.resultTitle}
          </h2>
          <p className="text-xs text-muted-foreground">{props.resultDescription}</p>
          {result.provisioningReadFailed ? (
            <p role="status" className="text-xs text-muted-foreground">
              {props.provisioningReadFailedMessage}
            </p>
          ) : !result.defaultLocaleConfirmed ? (
            // The read succeeded but a legacy/partial record has no confirmed default: say which
            // locale is being shown instead of presenting the submitted one as confirmed.
            <p role="status" className="text-xs text-muted-foreground">
              {props.defaultLocaleUnconfirmedMessage}
            </p>
          ) : null}
          <dl className="grid gap-2 text-sm sm:grid-cols-2">
            <div>
              <dt className="text-xs text-muted-foreground">{props.resultSlugLabel}</dt>
              <dd>{result.slug}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">{props.resultOrgIdLabel}</dt>
              <dd className="font-mono">{result.orgId}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">{props.resultDefaultLocaleLabel}</dt>
              <dd>
                {siteLocaleAutonym(result.defaultLocale)} ({result.defaultLocale})
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">{props.resultStateLabel}</dt>
              <dd>{stateText(props, result.state)}</dd>
            </div>
          </dl>
          <div className="space-y-1">
            <h3 className="text-xs font-medium">{props.resultStepsLabel}</h3>
            <ul className="space-y-1 text-sm">
              {orderedSteps(result.steps, result.invite).map((step) => (
                <li key={step.name} className="flex items-center justify-between gap-2">
                  <span>{stepLabel(props, step.name)}</span>
                  <span className="text-muted-foreground">
                    {stepStatusText(props, step.status)}
                  </span>
                </li>
              ))}
            </ul>
          </div>
          {result.invite ? (
            <div className="space-y-1">
              <h3 className="text-xs font-medium">{props.inviteResultTitle}</h3>
              <p className="text-sm">
                {result.invite.status === "failed"
                  ? filled(props.inviteFailedTemplate, { email: result.invite.email })
                  : filled(props.inviteInvitedTemplate, { email: result.invite.email })}
              </p>
              {inviteQueued === true ? (
                <p className="text-xs text-muted-foreground">{props.inviteEmailQueuedLabel}</p>
              ) : null}
              {inviteQueued === false ? (
                <p className="text-xs text-muted-foreground">{props.inviteEmailNotQueuedMessage}</p>
              ) : null}
            </div>
          ) : null}
          <div className="flex flex-wrap gap-3 text-sm">
            <button
              type="button"
              className="underline disabled:opacity-50"
              disabled={refreshing || loading || !canCreate}
              onClick={() => {
                void execute({
                  action: "refreshPlatformOnboarding",
                  params: { orgId: result.orgId },
                });
              }}
            >
              {refreshing ? props.refreshingStatusLabel : props.refreshStatusLabel}
            </button>
            <a
              className="underline"
              href={filled(tenantLanguagesHrefTemplate, {
                orgId: encodeURIComponent(result.orgId),
              })}
            >
              {tenantLanguagesLinkLabel}
            </a>
            <a className="underline" href={tenantListHref}>
              {tenantListLinkLabel}
            </a>
          </div>
          {refreshErrorText ? (
            <p role="alert" className="text-sm text-destructive">
              {refreshErrorText}
            </p>
          ) : null}
        </section>
      ) : null}
    </section>
  );
}
