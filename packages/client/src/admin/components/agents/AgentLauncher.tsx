import { useActions, useStateValue } from "@json-render/react";
import type { AgentAuthoritySummaryDto } from "@noname/contracts";
import type { MouseEvent } from "react";
import type { RegisteredAgent } from "../../../auth/agents";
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
import { ADMIN_STATE } from "../../../core/admin-state";
import type { ComponentCtx } from "../../../core/components/types";
import { useAdminManifest } from "../../../platform/admin-manifest";
import { navigateApp } from "../../../platform/app-navigation";
import { isPlatformPath } from "../../../platform-routes";
import type { AgentLauncherLabels } from "./agent-launcher-labels";
import { authorityLine, startBlockReason } from "./agent-workspace-model";

function launcherLinkProps(href: string): { href: string; onClick?: (event: MouseEvent) => void } {
  const spa = href.startsWith("/") && !href.startsWith("//") && isPlatformPath(href);
  if (!spa) return { href };
  return {
    href,
    onClick: (event: MouseEvent) => {
      event.preventDefault();
      navigateApp(href);
    },
  };
}

/**
 * The main admin dashboard's entry into agent work (RFC §9.0).
 *
 * It renders the server-computed authority line, the one-click "Build a landing page" route into the real
 * `/admin/agents/create` composer, and the permission-filtered review-queue count. When the user cannot propose
 * (or has no runnable agent), the start link is disabled with the server's own reason instead of being an empty
 * card. A reviewer without start permission still sees the review-queue link.
 */
export function AgentLauncher({ props }: ComponentCtx<AgentLauncherLabels>) {
  const { execute } = useActions();
  const manifest = useAdminManifest();
  const authority =
    (useStateValue(ADMIN_STATE.agentLaunch.authority) as
      | AgentAuthoritySummaryDto
      | null
      | undefined) ?? null;
  const agent =
    (useStateValue(ADMIN_STATE.agentLaunch.agent) as RegisteredAgent | null | undefined) ?? null;
  const blockCode = useStateValue(ADMIN_STATE.agentLaunch.blockCode) as string | null | undefined;
  const serverReason = useStateValue(ADMIN_STATE.agentLaunch.serverReason) as
    | string
    | null
    | undefined;
  const reviewsCount =
    (useStateValue(ADMIN_STATE.agentLaunch.reviewsCount) as number | undefined) ?? 0;
  const reviewsAvailable =
    (useStateValue(ADMIN_STATE.agentLaunch.reviewsAvailable) as boolean | undefined) ?? false;
  const loading = (useStateValue(ADMIN_STATE.agentLaunch.loading) as boolean | undefined) ?? false;
  const error = useStateValue(ADMIN_STATE.agentLaunch.error) as string | null | undefined;

  const routes = manifest.manifest?.routes ?? null;
  const reviewRouteAvailable =
    routes === null
      ? reviewsAvailable
      : routes.some((route) => route.path === "/admin/settings/agents/review");
  const settingsRouteAvailable =
    routes === null ? false : routes.some((route) => route.path === "/admin/settings/agents");

  const reason = startBlockReason(
    blockCode ?? (loading ? "loading" : undefined),
    serverReason,
    props,
  );
  const canStart = Boolean(authority) && blockCode === "none" && !loading;
  const quickHref = `${props.createHref}?agentType=site_builder&prompt=${encodeURIComponent(
    props.siteBuilderPrompt,
  )}`;
  const retry = () => {
    void execute({ action: "loadAgentLauncher" });
  };

  return (
    <Card className="border-primary/30 bg-primary/[0.02]">
      <CardHeader>
        <CardTitle>{props.heading}</CardTitle>
        <CardDescription>{props.description}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {error ? (
          <Alert variant="destructive">
            <AlertDescription>
              {props.errorLabel} {error}
            </AlertDescription>
            <Button type="button" size="sm" variant="outline" onClick={retry}>
              {props.retryLabel}
            </Button>
          </Alert>
        ) : null}

        {loading && !authority ? (
          <p className="text-sm text-muted-foreground">{props.loadingLabel}</p>
        ) : authority ? (
          <div className="space-y-1">
            <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
              {props.authorityTitle}
            </p>
            <p className="text-sm">{authorityLine(authority, props)}</p>
            {agent ? (
              <p className="text-xs text-muted-foreground">
                {agent.label} ({agent.slug})
              </p>
            ) : null}
          </div>
        ) : null}

        <div className="flex flex-wrap items-center gap-2">
          {canStart ? (
            <Button asChild>
              <a {...launcherLinkProps(quickHref)}>{props.quickActionLabel}</a>
            </Button>
          ) : (
            <Button type="button" disabled>
              {props.quickActionLabel}
            </Button>
          )}
          {canStart ? (
            <Button asChild variant="outline">
              <a {...launcherLinkProps(props.createHref)}>{props.openComposerLabel}</a>
            </Button>
          ) : null}
          {reviewRouteAvailable ? (
            <Button asChild variant="secondary">
              <a {...launcherLinkProps(props.reviewQueueHref)}>
                {props.reviewQueueLabel}
                {reviewsCount > 0 ? (
                  <Badge variant="outline" className="ml-2">
                    {reviewsCount}
                  </Badge>
                ) : null}
              </a>
            </Button>
          ) : null}
          {settingsRouteAvailable ? (
            <Button asChild variant="ghost">
              <a {...launcherLinkProps(props.agentsSettingsHref)}>{props.manageAgentsLabel}</a>
            </Button>
          ) : null}
        </div>

        {!loading && reason ? (
          <Alert>
            <AlertDescription>{reason}</AlertDescription>
          </Alert>
        ) : null}
      </CardContent>
    </Card>
  );
}
