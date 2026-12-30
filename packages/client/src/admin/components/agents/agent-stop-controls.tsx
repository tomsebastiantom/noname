import { useActions, useStateValue } from "@json-render/react";
import type { AdminComponentProps } from "@noname/catalog";
import { Alert, AlertDescription } from "../../../components/ui/alert";
import { Badge } from "../../../components/ui/badge";
import { Button } from "../../../components/ui/button";
import { useAdminSession } from "../../../auth/admin-access";
import type { AgentKillSwitch, RegisteredAgent } from "../../../auth/agents";
import { PERMISSIONS, sessionHasPermission } from "../../../auth/team-users";
import { ADMIN_STATE } from "../../../core/admin-state";
import { useMountAction } from "../../../core/components/MountAction";
import { mergeCatalogError, useCatalogSubmit } from "../../../core/use-catalog-submit";
import { AuditStamp } from "../shared/AuditStamp";

export type AgentStopControlLabels = AdminComponentProps<"AgentsAdmin">;

/**
 * The tenant-wide stop control sits in the Agents workspace header, outside the tabs, because it is a safety
 * action rather than a policy value. Only a viewer who may manage agents can see or use it; the server remains
 * the authority for both the read and the write.
 */
export function AgentStopGate({ labels }: { labels: AgentStopControlLabels }) {
  const { loading, session } = useAdminSession();
  if (loading || !sessionHasPermission(session, PERMISSIONS.AGENT_MANAGE)) return null;
  return <AgentStopControls labels={labels} />;
}

function AgentStopControls({ labels }: { labels: AgentStopControlLabels }) {
  const { execute } = useActions();
  const { submit, pending, error, success } = useCatalogSubmit();
  useMountAction("loadAgentRunControls");
  const registry = useStateValue(ADMIN_STATE.agents.registry) as RegisteredAgent[] | undefined;
  const registryLoading =
    (useStateValue(ADMIN_STATE.agents.registryLoading) as boolean | undefined) ?? true;
  const registryError = useStateValue(ADMIN_STATE.agents.registryError) as
    string | null | undefined;
  const switches =
    (useStateValue(ADMIN_STATE.agentPolicy.killSwitches) as AgentKillSwitch[] | undefined) ?? [];
  const loading =
    (useStateValue(ADMIN_STATE.agentPolicy.killSwitchesLoading) as boolean | undefined) ?? true;
  const loadError = useStateValue(ADMIN_STATE.agentPolicy.killSwitchesError) as
    string | null | undefined;
  const tenant = switches.find((row) => row.scope === "tenant") ?? null;
  const known = !loading && loadError === null;
  const stopped = tenant?.enabled === true;
  const displayError = mergeCatalogError(error, loadError ?? null);

  function toggleTenantStop(): void {
    if (!stopped && !window.confirm(labels.stopAllRunsConfirmMessage)) return;
    void submit({
      action: "setAgentKillSwitch",
      params: { scope: "tenant", enabled: !stopped },
      successMessage: stopped ? labels.stopClearedMessage : labels.stopEnabledMessage,
      onSuccess: () => {
        void execute({ action: "loadAgentsAdmin" });
      },
    });
  }

  // With nothing registered there is nothing to stop, and Create is blocked on the missing agent
  // anyway. Until the registry is known (or when the list read failed) the control stays absent
  // rather than showing an org-wide brake against an unknown inventory.
  if (registryLoading || registryError || registry === undefined || registry.length === 0) {
    return null;
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-col gap-3 rounded-lg border bg-card p-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
            {known ? (
              <Badge variant={stopped ? "muted" : "outline"}>
                {stopped ? labels.runsPausedLabel : labels.runsAllowedLabel}
              </Badge>
            ) : null}
            <span>{stopped ? labels.stopRunsImpactHint : labels.stopRunsOpenHint}</span>
          </div>
          {loading ? (
            <p className="text-xs text-muted-foreground">{labels.stopControlsLoadingLabel}</p>
          ) : null}
          {stopped && tenant?.reason ? (
            <p className="text-xs text-muted-foreground">
              {labels.stopReasonLabel}: {tenant.reason}
            </p>
          ) : null}
          {stopped && (tenant?.updatedBy || tenant?.updatedAt) ? (
            <p className="text-xs text-muted-foreground">
              <AuditStamp
                actor={tenant.updatedBy}
                at={tenant.updatedAt}
                unknownUserLabel={labels.unknownUserLabel}
              />
            </p>
          ) : null}
        </div>
        <Button
          type="button"
          size="sm"
          variant={stopped ? "outline" : "destructive"}
          disabled={pending || !known}
          onClick={toggleTenantStop}
        >
          {stopped ? labels.resumeAllRunsLabel : labels.stopAllRunsLabel}
        </Button>
      </div>
      {displayError ? (
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center gap-2">
            <span>
              {labels.stopControlsErrorLabel} {displayError}
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void execute({ action: "loadAgentRunControls" })}
            >
              {labels.stopControlsRetryLabel}
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}
      {success ? (
        <Alert>
          <AlertDescription>{success}</AlertDescription>
        </Alert>
      ) : null}
    </div>
  );
}
