import { useActions, useStateValue } from "@json-render/react";
import {
  type AdminAccessState,
  routeAccessState,
  useAdminSession,
} from "../../../auth/admin-access";
import type { RegisteredAgent } from "../../../auth/agents";
import { PERMISSIONS, sessionHasPermission } from "../../../auth/team-users";
import { Alert, AlertDescription } from "../../../components/ui/alert";
import { Button } from "../../../components/ui/button";
import { ADMIN_STATE } from "../../../core/admin-state";
import type { ComponentCtx } from "../../../core/components/types";
import { useCatalogSubmit } from "../../../core/use-catalog-submit";
import { AdminWriteScope } from "../shared/AdminWriteScope";
import { AdminListState } from "../shared/AdminListState";
import type { AgentsAdminLabels } from "./agents-admin-labels";
import { RegistryCard } from "./registry-card";

type AgentsAdminFormBodyProps = ComponentCtx<AgentsAdminLabels> & {
  session: ReturnType<typeof useAdminSession>["session"];
  writeState: AdminAccessState;
};

function AgentsAdminFormBody({ props, session, writeState }: AgentsAdminFormBodyProps) {
  const labels = props;
  const catalog = useCatalogSubmit();
  const { submit, error, success } = catalog;
  const { execute } = useActions();

  const registryValue = useStateValue(ADMIN_STATE.agents.registry) as RegisteredAgent[] | undefined;
  const registry = registryValue ?? [];
  const registryNextCursor = useStateValue(ADMIN_STATE.agents.registryNextCursor) as
    string | null | undefined;
  const registryCursors = (useStateValue(ADMIN_STATE.agents.registryCursors) as
    Array<string | null> | undefined) ?? [null];
  const loading = (useStateValue(ADMIN_STATE.agents.loading) as boolean | undefined) ?? true;
  const registryLoading =
    (useStateValue(ADMIN_STATE.agents.registryLoading) as boolean | undefined) ?? false;
  const registryError = useStateValue(ADMIN_STATE.agents.registryError) as
    string | null | undefined;
  const loadError = useStateValue(ADMIN_STATE.agents.error) as string | null | undefined;
  const mintedToken = useStateValue(ADMIN_STATE.agents.mintedToken) as string | null | undefined;
  const mintedExpires = useStateValue(ADMIN_STATE.agents.mintedTokenExpiresAt) as
    string | null | undefined;
  const canManageStops = sessionHasPermission(session, PERMISSIONS.AGENT_MANAGE);

  function nextRegistryPage(): void {
    if (!registryNextCursor) return;
    void execute({ action: "nextAgentRegistryPage" });
  }

  function previousRegistryPage(): void {
    if (registryCursors.length <= 1) return;
    void execute({ action: "previousAgentRegistryPage" });
  }

  if (loading) {
    return (
      <AdminListState
        loading
        itemCount={0}
        loadingLabel={labels.loadingLabel}
        emptyMessage={labels.emptyRegistryMessage}
      >
        {null}
      </AdminListState>
    );
  }

  return (
    <div className="space-y-6">
      {loadError ? (
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center gap-2">
            <span>{loadError}</span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void execute({ action: "loadAgentsAdmin" })}
            >
              {labels.retryLabel}
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}
      {error ? (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      {success ? (
        <Alert>
          <AlertDescription>{success}</AlertDescription>
        </Alert>
      ) : null}
      {mintedToken ? (
        <Alert>
          <AlertDescription className="space-y-2">
            <p className="font-medium">{labels.mintSuccessMessage}</p>
            <code className="block break-all rounded bg-muted px-2 py-1 text-xs">
              {mintedToken}
            </code>
            {mintedExpires ? (
              <p className="text-xs text-muted-foreground">
                {labels.tokenExpiresLabel}: {new Date(mintedExpires).toLocaleString()}
              </p>
            ) : null}
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void submit({ action: "clearMintedAgentToken", params: {} })}
            >
              {labels.dismissLabel}
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      <RegistryCard
        labels={labels}
        registry={registry}
        catalog={catalog}
        canManageStops={canManageStops && writeState !== "unavailable"}
        registryNextCursor={registryNextCursor}
        registryCursors={registryCursors}
        loading={registryLoading}
        error={registryError ?? null}
        onRetry={() => void execute({ action: "loadAgentsAdmin" })}
        onNextRegistryPage={nextRegistryPage}
        onPreviousRegistryPage={previousRegistryPage}
      />
    </div>
  );
}

/**
 * The Agents tab lists workers and their per-agent controls. Its session read is shared with the route's write
 * scope; each worker's runs, limits and folder access live in their own URL-backed tabs.
 */
export function AgentsAdminForm(props: ComponentCtx<AgentsAdminLabels>) {
  const { loading, session, retry } = useAdminSession();
  const writeState = routeAccessState("agents", loading, session);
  return (
    <AdminWriteScope state={writeState} onRetry={retry}>
      <AgentsAdminFormBody {...props} session={session} writeState={writeState} />
    </AdminWriteScope>
  );
}
