import { useActions, useStateStore, useStateValue } from "@json-render/react";
import {
  type AgentAuthoritySummaryDto,
  agentOptionLabel,
  type LlmComposerEligibilityDto,
} from "@noname/contracts";
import { DEFAULT_CONTENT_LOCALE } from "@noname/documents";
import { useEffect, useMemo, useState } from "react";
import type { RegisteredAgent } from "../../../auth/agents";
import { Alert, AlertDescription } from "../../../components/ui/alert";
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
import { ADMIN_STATE } from "../../../core/admin-state";
import { useMountAction } from "../../../core/components/MountAction";
import type { ComponentCtx } from "../../../core/components/types";
import { mergeCatalogError, useCatalogSubmit } from "../../../core/use-catalog-submit";
import { isReservedPageAddress, resolvePageAddress } from "../../../data/page-address";
import { formatRouteLocaleOption, normalizeRoutePathInput } from "../../../data/routing-entries";
import { listEnabledContentLocales } from "../../../documents/content-entries";
import { useAdminManifest } from "../../../platform/admin-manifest";
import { navigateApp } from "../../../platform/app-navigation";
import { fillTemplate, modelKey } from "../integrations/llm-admin-model";
import type { AgentCreateComposerLabels } from "./agent-create-labels";
import { authorityLine, draftKindLabelFor, startBlockReason } from "./agent-workspace-model";
import { suggestPageAddress } from "./page-address-suggestion";

function queryValue(search: string, key: string): string | null {
  const value = new URLSearchParams(search).get(key);
  return value?.trim() ? value : null;
}

const SELECT_CLASS =
  "flex h-9 w-full max-w-md rounded-md border border-input bg-transparent px-3 py-1 text-sm";

/**
 * The dedicated agent composer (`/admin/agents/create`, RFC §9.1).
 *
 * The agent type and optional prompt come from the URL so the dashboard's "Build a landing page" is a real
 * deep-link (and refresh-safe). The start button is driven by the server's authority summary plus the runnable
 * registered agent; there are no per-tool checkboxes. "Generate + request review" only changes the run workspace's
 * post-start action — it uses the same ceiling and never applies a draft.
 */
export function AgentCreateComposer({ props }: ComponentCtx<AgentCreateComposerLabels>) {
  const { execute } = useActions();
  const { set } = useStateStore();
  const catalog = useCatalogSubmit();
  const manifest = useAdminManifest();

  const search = typeof window === "undefined" ? "" : window.location.search;
  const agentType = useMemo(() => queryValue(search, "agentType") ?? "site_builder", [search]);
  const initialPrompt = useMemo(() => queryValue(search, "prompt") ?? "", [search]);
  const loadParams = useMemo(() => ({ agentType }), [agentType]);
  useMountAction("loadAgentCreate", loadParams);

  const authority =
    (useStateValue(ADMIN_STATE.agentCreate.authority) as
      | AgentAuthoritySummaryDto
      | null
      | undefined) ?? null;
  const agent =
    (useStateValue(ADMIN_STATE.agentCreate.agent) as RegisteredAgent | null | undefined) ?? null;
  const blockCode = useStateValue(ADMIN_STATE.agentCreate.blockCode) as string | null | undefined;
  const serverReason = useStateValue(ADMIN_STATE.agentCreate.serverReason) as
    | string
    | null
    | undefined;
  const loading = (useStateValue(ADMIN_STATE.agentCreate.loading) as boolean | undefined) ?? true;
  const loadError = useStateValue(ADMIN_STATE.agentCreate.error) as string | null | undefined;
  const startedRunId = useStateValue(ADMIN_STATE.agentCreate.startedRunId) as
    | string
    | null
    | undefined;
  const startedRequestReview = useStateValue(ADMIN_STATE.agentCreate.startedRequestReview) as
    | boolean
    | undefined;
  const eligibility =
    (useStateValue(ADMIN_STATE.agentCreate.eligibility) as
      | LlmComposerEligibilityDto
      | null
      | undefined) ?? null;
  const eligibilityError = useStateValue(ADMIN_STATE.agentCreate.eligibilityError) as
    | string
    | null
    | undefined;

  const [prompt, setPrompt] = useState(initialPrompt);
  const [mode, setMode] = useState<"drafts" | "review">("drafts");
  const [modelKeyChoice, setModelKeyChoice] = useState<string | null>(null);
  const [credentialChoice, setCredentialChoice] = useState<string | null>(null);
  const models = eligibility?.models ?? [];
  const selectedModel = useMemo(() => {
    if (models.length === 0) return null;
    if (modelKeyChoice) {
      const chosen = models.find((entry) => modelKey(entry.model) === modelKeyChoice);
      if (chosen) return chosen;
    }
    const defaultRef = eligibility?.defaultModel ?? null;
    const preferred = defaultRef
      ? models.find(
          (entry) =>
            entry.model.providerId === defaultRef.providerId &&
            entry.model.modelId === defaultRef.modelId,
        )
      : undefined;
    return preferred ?? models[0] ?? null;
  }, [models, modelKeyChoice, eligibility]);
  const credentialChoices = selectedModel?.credentialChoices ?? [];
  const selectedCredentialId = useMemo(() => {
    if (credentialChoices.length <= 1) return null;
    const chosen = credentialChoice
      ? credentialChoices.find((entry) => entry.credentialId === credentialChoice)
      : undefined;
    if (chosen) return chosen.credentialId;
    const defaultCredentialId = eligibility?.defaultCredentialId ?? null;
    const fallback =
      defaultCredentialId &&
      credentialChoices.some((entry) => entry.credentialId === defaultCredentialId)
        ? defaultCredentialId
        : (credentialChoices[0]?.credentialId ?? null);
    return fallback;
  }, [credentialChoices, credentialChoice, eligibility]);
  const eligibilityBlocked = eligibility?.blocked ?? null;
  const defaultIssueActive = Boolean(eligibility?.defaultIssue && !eligibilityBlocked);
  // `defaultIssue` means the implicit default path is broken: require an explicit model choice
  // before starting (the inline message tells the person to choose one).
  const explicitModelChosen = modelKeyChoice !== null;
  const eligibilityReady =
    Boolean(eligibility) &&
    !eligibilityError &&
    !eligibilityBlocked &&
    selectedModel !== null &&
    (!defaultIssueActive || explicitModelChosen);
  const asksForPageAddress = agentType === "site_builder";
  const initialSuggestion = useMemo(
    () =>
      asksForPageAddress
        ? suggestPageAddress(initialPrompt, { isReserved: isReservedPageAddress })
        : null,
    [asksForPageAddress, initialPrompt],
  );
  const [pageAddress, setPageAddress] = useState(initialSuggestion ?? "");
  const [pageAddressEdited, setPageAddressEdited] = useState(false);
  const [defaultLocale, setDefaultLocale] = useState(DEFAULT_CONTENT_LOCALE);
  const [localeReady, setLocaleReady] = useState(!asksForPageAddress);
  const [localeFailed, setLocaleFailed] = useState(false);
  const [addressState, setAddressState] = useState<
    "idle" | "checking" | "available" | "taken" | "error"
  >("idle");
  const host = typeof window === "undefined" ? "" : window.location.host;
  const normalizedPageAddress = useMemo(
    () => (asksForPageAddress ? normalizeRoutePathInput(pageAddress) : null),
    [asksForPageAddress, pageAddress],
  );
  const pageAddressShapeError = !asksForPageAddress
    ? null
    : pageAddress.trim() === ""
      ? props.pageAddressRequiredLabel
      : normalizedPageAddress === null || isReservedPageAddress(normalizedPageAddress)
        ? props.pageAddressInvalidLabel
        : null;
  const pageAddressMessage =
    pageAddressShapeError ??
    (asksForPageAddress && localeFailed
      ? props.pageAddressCheckFailedLabel
      : asksForPageAddress && normalizedPageAddress
        ? addressState === "taken"
          ? props.pageAddressTakenLabel
          : addressState === "error"
            ? props.pageAddressCheckFailedLabel
            : null
        : null);
  const pageAddressReady =
    !asksForPageAddress ||
    (pageAddressShapeError === null &&
      !localeFailed &&
      addressState === "available" &&
      normalizedPageAddress !== null);

  useEffect(() => {
    if (!startedRunId) return;
    set(ADMIN_STATE.agentCreate.startedRunId, null);
    navigateApp(
      `/admin/agents/runs/${encodeURIComponent(startedRunId)}${
        startedRequestReview ? "?requestReview=1" : ""
      }`,
    );
  }, [startedRunId, startedRequestReview, set]);

  // A suggestion follows the prompt until the person edits the address themselves. The suggestion is
  // deterministic; the user-confirmed value is what the run receives.
  useEffect(() => {
    if (!asksForPageAddress || pageAddressEdited) return;
    setPageAddress(suggestPageAddress(prompt, { isReserved: isReservedPageAddress }) ?? "");
  }, [asksForPageAddress, pageAddressEdited, prompt]);

  useEffect(() => {
    if (!asksForPageAddress) {
      setLocaleReady(true);
      return;
    }
    let cancelled = false;
    setLocaleFailed(false);
    setLocaleReady(false);
    void listEnabledContentLocales()
      .then(({ defaultLocale: locale }) => {
        if (cancelled) return;
        setDefaultLocale(locale || DEFAULT_CONTENT_LOCALE);
        setLocaleReady(true);
      })
      .catch(() => {
        if (cancelled) return;
        setDefaultLocale(DEFAULT_CONTENT_LOCALE);
        setLocaleFailed(true);
        setLocaleReady(true);
      });
    return () => {
      cancelled = true;
    };
  }, [asksForPageAddress]);

  // Availability is a deterministic read of the live route resolver. The server repeats the check when a
  // route is created, so this only tells the person early; it is never the authority for the stored path.
  useEffect(() => {
    if (
      !asksForPageAddress ||
      pageAddressShapeError !== null ||
      normalizedPageAddress === null ||
      !localeReady ||
      localeFailed
    ) {
      setAddressState("idle");
      return;
    }
    let cancelled = false;
    setAddressState("checking");
    const timer = window.setTimeout(() => {
      void resolvePageAddress(normalizedPageAddress, defaultLocale)
        .then((route) => {
          if (!cancelled) setAddressState(route ? "taken" : "available");
        })
        .catch(() => {
          if (!cancelled) setAddressState("error");
        });
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    asksForPageAddress,
    defaultLocale,
    localeFailed,
    localeReady,
    normalizedPageAddress,
    pageAddressShapeError,
  ]);

  const startReason = startBlockReason(loading ? "loading" : blockCode, serverReason, props);
  const agentMissing = !loading && blockCode === "none" && !agent;
  const promptMissing = prompt.trim().length === 0;
  const canStart =
    !loading && Boolean(authority) && Boolean(agent) && blockCode === "none" && eligibilityReady;

  const routes = manifest.manifest?.routes ?? null;
  const reviewRouteAvailable =
    routes === null
      ? false
      : routes.some((route) => route.path === "/admin/settings/agents/review");
  const settingsRouteAvailable =
    routes === null ? false : routes.some((route) => route.path === "/admin/settings/agents");

  const cannot = (authority?.cannot ?? []).filter((entry) => entry.kind !== "start");
  const start = () => {
    if (!agent || !selectedModel) return;
    if (
      asksForPageAddress &&
      (normalizedPageAddress === null ||
        pageAddressShapeError !== null ||
        addressState !== "available")
    ) {
      return;
    }
    catalog.reset();
    void catalog.submit({
      action: "startAgentRun",
      params: {
        agentType,
        registeredAgentId: agent.id,
        prompt: prompt.trim(),
        mode,
        model: selectedModel.model,
        ...(credentialChoices.length > 1 && selectedCredentialId
          ? { credentialId: selectedCredentialId }
          : {}),
        ...(asksForPageAddress && normalizedPageAddress
          ? { pageAddress: { path: normalizedPageAddress, locale: defaultLocale } }
          : {}),
      },
    });
  };
  const retry = () => {
    void execute({ action: "loadAgentCreate", params: loadParams });
  };

  return (
    <div className="max-w-4xl space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <CardTitle>{props.title}</CardTitle>
          {props.description ? (
            <CardDescription className="mt-1">{props.description}</CardDescription>
          ) : null}
        </div>
        <Button asChild variant="ghost" size="sm">
          <a
            href={props.dashboardHref}
            onClick={(event) => {
              event.preventDefault();
              navigateApp(props.dashboardHref);
            }}
          >
            {props.backToDashboardLabel}
          </a>
        </Button>
      </div>

      {loadError ? (
        <Alert variant="destructive">
          <AlertDescription>
            {props.errorLabel} {loadError}
          </AlertDescription>
          <Button type="button" size="sm" variant="outline" onClick={retry}>
            {props.retryLabel}
          </Button>
        </Alert>
      ) : null}
      {catalog.error ? (
        <Alert variant="destructive">
          <AlertDescription>{mergeCatalogError(catalog.error, loadError)}</AlertDescription>
        </Alert>
      ) : null}
      {catalog.success ? (
        <Alert>
          <AlertDescription>{catalog.success}</AlertDescription>
        </Alert>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{props.promptLabel}</CardTitle>
          <CardDescription>{props.promptHint}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {loading ? (
            <p className="text-sm text-muted-foreground">{props.loadingLabel}</p>
          ) : authority ? (
            <div className="space-y-2 rounded-lg border p-3">
              <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                {props.authorityTitle}
              </p>
              <p className="text-sm">{authorityLine(authority, props)}</p>
              {agent ? (
                <p className="text-xs text-muted-foreground">
                  {props.agentLabel}: {agentOptionLabel(agent)}
                </p>
              ) : null}
              {cannot.length > 0 ? (
                <div className="mt-2 space-y-1">
                  <p className="text-xs font-medium text-muted-foreground">
                    {props.authorityCannotTitle}
                  </p>
                  <ul className="space-y-1 text-xs text-muted-foreground">
                    {cannot.map((entry) => (
                      <li key={entry.kind}>
                        {draftKindLabelFor(entry.kind, props)} — {entry.reason}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
          ) : null}

          <div className="space-y-2">
            <Label htmlFor="agent-create-prompt">{props.promptLabel}</Label>
            <Input
              id="agent-create-prompt"
              value={prompt}
              placeholder={props.promptPlaceholder}
              onChange={(event) => setPrompt(event.target.value)}
            />
            {agentType === "site_builder" ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setPrompt(props.siteBuilderPrompt)}
              >
                {props.quickActionLabel}
              </Button>
            ) : null}
          </div>

          {eligibilityError ? (
            <Alert variant="destructive">
              <AlertDescription>
                {props.eligibilityErrorLabel} {eligibilityError}
              </AlertDescription>
            </Alert>
          ) : null}
          {eligibility && models.length > 0 ? (
            <div className="space-y-3 rounded-lg border p-3">
              <div className="space-y-2">
                <Label htmlFor="agent-create-model">{props.modelLabel}</Label>
                <select
                  id="agent-create-model"
                  className={SELECT_CLASS}
                  value={selectedModel ? modelKey(selectedModel.model) : ""}
                  onChange={(event) => setModelKeyChoice(event.target.value)}
                >
                  {models.map((entry) => (
                    <option key={modelKey(entry.model)} value={modelKey(entry.model)}>
                      {fillTemplate(props.modelOptionTemplate, {
                        model: entry.displayName ?? entry.model.modelId,
                        provider: entry.providerName,
                      })}
                      {entry.isDefault ? props.modelDefaultSuffixLabel : ""}
                    </option>
                  ))}
                </select>
              </div>
              {credentialChoices.length > 1 ? (
                <div className="space-y-2">
                  <Label htmlFor="agent-create-credential">{props.credentialLabel}</Label>
                  <select
                    id="agent-create-credential"
                    className={SELECT_CLASS}
                    value={selectedCredentialId ?? ""}
                    onChange={(event) => setCredentialChoice(event.target.value)}
                  >
                    {credentialChoices.map((choice) => (
                      <option key={choice.credentialId} value={choice.credentialId}>
                        {fillTemplate(props.credentialOptionTemplate, {
                          provider: choice.providerName,
                          label: choice.label,
                          funding: props.fundingLabels?.[choice.funding] ?? choice.funding,
                          last4: choice.last4 ?? "",
                          remaining:
                            choice.remainingMonthlyTokens == null
                              ? props.credentialRemainingUnlimitedLabel
                              : String(choice.remainingMonthlyTokens),
                        })}
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}
            </div>
          ) : null}
          {eligibilityBlocked ? (
            <Alert variant="destructive">
              <AlertDescription>
                {fillTemplate(props.eligibilityBlockedTemplate, {
                  code: eligibilityBlocked.code,
                  message: eligibilityBlocked.message,
                })}
              </AlertDescription>
            </Alert>
          ) : null}
          {eligibility?.defaultIssue && !eligibilityBlocked ? (
            <Alert>
              <AlertDescription>
                {fillTemplate(props.eligibilityDefaultIssueTemplate, {
                  code: eligibility.defaultIssue.code,
                  message: eligibility.defaultIssue.message,
                })}
              </AlertDescription>
            </Alert>
          ) : null}

          {asksForPageAddress ? (
            <div className="space-y-2">
              <Label htmlFor="agent-create-page-address">{props.pageAddressLabel}</Label>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm text-muted-foreground">{host}</span>
                <Input
                  id="agent-create-page-address"
                  value={pageAddress}
                  placeholder={props.pageAddressPlaceholder}
                  className="min-w-0 flex-1"
                  aria-invalid={pageAddressShapeError !== null}
                  aria-describedby="agent-create-page-address-hint"
                  onChange={(event) => {
                    setPageAddressEdited(true);
                    setPageAddress(event.target.value);
                  }}
                  onBlur={() => {
                    const normalized = normalizeRoutePathInput(pageAddress);
                    if (normalized) setPageAddress(normalized);
                  }}
                />
              </div>
              <p id="agent-create-page-address-hint" className="text-xs text-muted-foreground">
                {props.pageAddressHint}
              </p>
              {localeReady && !localeFailed ? (
                <p className="text-xs text-muted-foreground">
                  {props.pageAddressLanguageLabel}: {formatRouteLocaleOption(defaultLocale)}
                </p>
              ) : null}
              {pageAddressMessage ? (
                <p role="alert" className="text-xs text-destructive">
                  {pageAddressMessage}
                </p>
              ) : addressState === "checking" ? (
                <p className="text-xs text-muted-foreground">{props.pageAddressCheckingLabel}</p>
              ) : null}
            </div>
          ) : null}

          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">{props.modeLabel}</legend>
            <label className="flex items-start gap-2 text-sm">
              <input
                type="radio"
                name="agent-create-mode"
                value="drafts"
                checked={mode === "drafts"}
                onChange={() => setMode("drafts")}
              />
              <span>
                <span className="font-medium">{props.modeDraftsLabel}</span>
                <span className="block text-xs text-muted-foreground">{props.modeDraftsHint}</span>
              </span>
            </label>
            <label className="flex items-start gap-2 text-sm">
              <input
                type="radio"
                name="agent-create-mode"
                value="review"
                checked={mode === "review"}
                onChange={() => setMode("review")}
              />
              <span>
                <span className="font-medium">{props.modeRequestReviewLabel}</span>
                <span className="block text-xs text-muted-foreground">
                  {props.modeRequestReviewHint}
                </span>
              </span>
            </label>
          </fieldset>

          {!loading && startReason ? (
            <Alert>
              <AlertDescription>{startReason}</AlertDescription>
            </Alert>
          ) : null}
          {agentMissing ? (
            <Alert>
              <AlertDescription>{props.startBlockedAgentMissingLabel}</AlertDescription>
            </Alert>
          ) : null}
          {promptMissing && canStart ? (
            <Alert>
              <AlertDescription>{props.startBlockedPromptLabel}</AlertDescription>
            </Alert>
          ) : null}

          <div className="flex flex-wrap items-center gap-3">
            <Button
              type="button"
              disabled={!canStart || promptMissing || !pageAddressReady || catalog.pending}
              onClick={start}
            >
              {catalog.pending ? props.startingLabel : props.startLabel}
            </Button>
            {reviewRouteAvailable ? (
              <Button asChild variant="outline" size="sm">
                <a
                  href={props.reviewQueueHref}
                  onClick={(event) => {
                    event.preventDefault();
                    navigateApp(props.reviewQueueHref);
                  }}
                >
                  {props.reviewQueueLabel}
                </a>
              </Button>
            ) : null}
            {settingsRouteAvailable ? (
              <Button asChild variant="ghost" size="sm">
                <a
                  href={props.agentsSettingsHref}
                  onClick={(event) => {
                    event.preventDefault();
                    navigateApp(props.agentsSettingsHref);
                  }}
                >
                  {props.agentsSettingsLabel}
                </a>
              </Button>
            ) : null}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
