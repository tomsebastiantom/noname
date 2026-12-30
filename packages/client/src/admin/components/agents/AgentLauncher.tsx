import { useActions, useStateValue } from "@json-render/react";
import type { AgentAuthoritySummaryDto } from "@noname/contracts";
import type { MouseEvent } from "react";
import { Alert, AlertDescription } from "../../../components/ui/alert";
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
import { navigateApp } from "../../../platform/app-navigation";
import { isPlatformPath } from "../../../platform-routes";
import type { AgentLauncherLabels } from "./agent-launcher-labels";
import { startBlockReason } from "./agent-workspace-model";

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
 * The Dashboard's Start card. It offers the one shipped job, without the agent identity, authority paragraph or
 * review-queue shortcuts: those belong in the composer and the Draft reviews menu, and the global review count
 * stays in the top bar.
 */
export function AgentLauncher({ props }: ComponentCtx<AgentLauncherLabels>) {
  const { execute } = useActions();
  const authority =
    (useStateValue(ADMIN_STATE.agentLaunch.authority) as
      AgentAuthoritySummaryDto | null | undefined) ?? null;
  const blockCode = useStateValue(ADMIN_STATE.agentLaunch.blockCode) as string | null | undefined;
  const serverReason = useStateValue(ADMIN_STATE.agentLaunch.serverReason) as
    string | null | undefined;
  const loading = (useStateValue(ADMIN_STATE.agentLaunch.loading) as boolean | undefined) ?? false;
  const error = useStateValue(ADMIN_STATE.agentLaunch.error) as string | null | undefined;

  const reason = startBlockReason(
    blockCode ?? (loading ? "loading" : undefined),
    serverReason,
    props,
  );
  const canStart = Boolean(authority) && blockCode === "none" && !loading;
  const quickHref = `${props.createHref}?agentType=site_builder`;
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
