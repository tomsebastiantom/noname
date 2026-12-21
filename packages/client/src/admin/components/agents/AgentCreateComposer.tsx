import { useActions, useStateStore, useStateValue } from "@json-render/react";
import type { AgentAuthoritySummaryDto } from "@noname/contracts";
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
import { useAdminManifest } from "../../../platform/admin-manifest";
import { navigateApp } from "../../../platform/app-navigation";
import type { AgentCreateComposerLabels } from "./agent-create-labels";
import { authorityLine, draftKindLabelFor, startBlockReason } from "./agent-workspace-model";

function queryValue(search: string, key: string): string | null {
  const value = new URLSearchParams(search).get(key);
  return value?.trim() ? value : null;
}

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

  const [prompt, setPrompt] = useState(initialPrompt);
  const [mode, setMode] = useState<"drafts" | "review">("drafts");

  useEffect(() => {
    if (!startedRunId) return;
    set(ADMIN_STATE.agentCreate.startedRunId, null);
    navigateApp(
      `/admin/agents/runs/${encodeURIComponent(startedRunId)}${
        startedRequestReview ? "?requestReview=1" : ""
      }`,
    );
  }, [startedRunId, startedRequestReview, set]);

  const startReason = startBlockReason(loading ? "loading" : blockCode, serverReason, props);
  const agentMissing = !loading && blockCode === "none" && !agent;
  const promptMissing = prompt.trim().length === 0;
  const canStart = !loading && Boolean(authority) && Boolean(agent) && blockCode === "none";

  const routes = manifest.manifest?.routes ?? null;
  const reviewRouteAvailable =
    routes === null
      ? false
      : routes.some((route) => route.path === "/admin/settings/agents/review");
  const settingsRouteAvailable =
    routes === null ? false : routes.some((route) => route.path === "/admin/settings/agents");

  const cannot = (authority?.cannot ?? []).filter((entry) => entry.kind !== "start");
  const start = () => {
    if (!agent) return;
    catalog.reset();
    void catalog.submit({
      action: "startAgentRun",
      params: {
        agentType,
        registeredAgentId: agent.id,
        prompt: prompt.trim(),
        mode,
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
                  {props.agentLabel}: {agent.label} ({agent.slug})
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
              disabled={!canStart || promptMissing || catalog.pending}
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
