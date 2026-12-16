import { useActions, useStateValue } from "@json-render/react";
import { AGENT_CATALOGUE, type AgentPolicies } from "@noname/contracts";
import { useMemo, useState } from "react";
import { permissionAccessState, useAdminSession } from "../../../auth/admin-access";
import type { AgentBudgetStatus, AgentKillSwitch, RegisteredAgent } from "../../../auth/agents";
import { PERMISSIONS } from "../../../auth/team-users";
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
import { Input } from "../../../components/ui/input";
import { ADMIN_STATE } from "../../../core/admin-state";
import type { ComponentCtx } from "../../../core/components/types";
import { mergeCatalogError, useCatalogSubmit } from "../../../core/use-catalog-submit";
import { AdminWriteStateNotice } from "../shared/AdminWriteScope";
import { DataTable } from "../shared/DataTable";
import type { AgentPolicyAdminLabels } from "./agent-policy-labels";
import {
  agentKillState,
  effectivePolicy,
  POLICY_FIELDS,
  type PolicyField,
  type PolicyFormValues,
  policyFormValues,
  policyHasOverride,
  policyWriteFromForm,
  tenantSwitch,
} from "./agent-policy-model";

type KillSwitchRow = {
  id: string;
  label: string;
  switch: AgentKillSwitch | null;
};

/**
 * F4's policy surface (G5): what each agent type is allowed to spend and how often, and the stops that refuse its runs.
 *
 * Reads are the numbers the guard enforces — `GET /api/agents/budget`'s resolved `agentPolicies` (L36) plus the stored
 * overrides in `tenant_settings.agentPolicies`. Writes go through the **existing** settings route
 * (`PUT /api/tenants_settings`, two-level merge, `auth:manage`) and the existing kill-switch route (`agent:manage`) —
 * this panel adds no endpoint. Each read has its own guard, so a reviewer who may see the numbers but not toggle a
 * switch still gets the numbers (the alt: one refusal blanked the whole panel).
 */
export function AgentPolicyForm({ props }: ComponentCtx<AgentPolicyAdminLabels>) {
  const labels = props;
  const catalog = useCatalogSubmit();
  const { submit, error, success } = catalog;
  const { execute } = useActions();
  const { loading: sessionLoading, session, retry: retrySession } = useAdminSession();

  const budget = useStateValue(ADMIN_STATE.agentPolicy.budget) as
    | AgentBudgetStatus
    | null
    | undefined;
  const storedPolicies =
    (useStateValue(ADMIN_STATE.agentPolicy.storedPolicies) as AgentPolicies | undefined) ?? {};
  const killSwitches =
    (useStateValue(ADMIN_STATE.agentPolicy.killSwitches) as AgentKillSwitch[] | undefined) ?? [];
  const killSwitchesNextCursor = useStateValue(ADMIN_STATE.agentPolicy.killSwitchesNextCursor) as
    | string
    | null
    | undefined;
  const killSwitchesCursors =
    (useStateValue(ADMIN_STATE.agentPolicy.killSwitchesCursors) as
      | Array<string | null>
      | undefined) ?? [null];
  const killSwitchesError = useStateValue(ADMIN_STATE.agentPolicy.killSwitchesError) as
    | string
    | null
    | undefined;
  const registry =
    (useStateValue(ADMIN_STATE.agentPolicy.registry) as RegisteredAgent[] | undefined) ?? [];
  const loading = (useStateValue(ADMIN_STATE.agentPolicy.loading) as boolean | undefined) ?? true;
  const loadError = useStateValue(ADMIN_STATE.agentPolicy.error) as string | null | undefined;

  const [editingType, setEditingType] = useState<string | null>(null);
  const [formValues, setFormValues] = useState<PolicyFormValues>(policyFormValues(null));
  const [invalidFields, setInvalidFields] = useState<PolicyField[]>([]);

  // A narrower write permission than the panel's own gate: policy edits need auth:manage, switches need
  // agent:manage. The state keeps "not allowed" apart from "could not check" (AUTH-03).
  const policyWrite = permissionAccessState(sessionLoading, session, PERMISSIONS.AUTH_MANAGE);
  const switchesWrite = permissionAccessState(sessionLoading, session, PERMISSIONS.AGENT_MANAGE);
  const canEditPolicy = policyWrite === "allowed";
  const canManageSwitches = switchesWrite === "allowed";
  // A refused switch read is not a reason to offer a toggle whose current state we cannot show.
  const switchesReadable = !killSwitchesError;

  const policyColumns = useMemo(
    () => [
      {
        key: "agent",
        header: labels.agentColumnHeader,
        cell: (entry: (typeof AGENT_CATALOGUE)[number]) => entry.label,
      },
      {
        key: "type",
        header: labels.typeColumnHeader,
        cell: (entry: (typeof AGENT_CATALOGUE)[number]) => (
          <code className="text-xs">{entry.type}</code>
        ),
      },
      {
        key: "draftKinds",
        header: labels.draftKindsColumnHeader,
        cell: (entry: (typeof AGENT_CATALOGUE)[number]) =>
          entry.draftKinds.length > 0 ? entry.draftKinds.join(", ") : labels.noDraftKindsLabel,
      },
      {
        key: "tools",
        header: labels.toolsColumnHeader,
        cell: (entry: (typeof AGENT_CATALOGUE)[number]) => (
          <span className="text-xs text-muted-foreground">{entry.tools.join(", ")}</span>
        ),
      },
      {
        key: "runCeiling",
        header: labels.runCeilingColumnHeader,
        cell: (entry: (typeof AGENT_CATALOGUE)[number]) =>
          effectivePolicy(budget, entry.type)?.runCeiling.toLocaleString() ?? "—",
      },
      {
        key: "monthlyBudget",
        header: labels.monthlyBudgetColumnHeader,
        cell: (entry: (typeof AGENT_CATALOGUE)[number]) =>
          effectivePolicy(budget, entry.type)?.monthlyBudget.toLocaleString() ?? "—",
      },
      {
        key: "actionsPerRun",
        header: labels.actionsPerRunColumnHeader,
        cell: (entry: (typeof AGENT_CATALOGUE)[number]) =>
          effectivePolicy(budget, entry.type)?.actionsPerRun ?? "—",
      },
      {
        key: "runsPerMinute",
        header: labels.runsPerMinuteColumnHeader,
        cell: (entry: (typeof AGENT_CATALOGUE)[number]) =>
          effectivePolicy(budget, entry.type)?.runsPerMinute ?? "—",
      },
      {
        key: "override",
        header: labels.overrideColumnHeader,
        cell: (entry: (typeof AGENT_CATALOGUE)[number]) => (
          <Badge variant={policyHasOverride(storedPolicies[entry.type]) ? "default" : "outline"}>
            {policyHasOverride(storedPolicies[entry.type])
              ? labels.overrideOnLabel
              : labels.overrideOffLabel}
          </Badge>
        ),
      },
      {
        key: "killState",
        header: labels.killStateColumnHeader,
        cell: (entry: (typeof AGENT_CATALOGUE)[number]) => {
          const state = agentKillState({
            agentType: entry.type,
            registry,
            switches: killSwitches,
          });
          const stateLabel = {
            tenant: labels.killTenantLabel,
            agent: labels.killAgentLabel,
            off: labels.killOffLabel,
          }[state];
          return <Badge variant={state === "off" ? "outline" : "muted"}>{stateLabel}</Badge>;
        },
      },
      {
        key: "actions",
        header: "",
        cell: (entry: (typeof AGENT_CATALOGUE)[number]) => (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={catalog.pending || !canEditPolicy}
            onClick={() => {
              setEditingType(entry.type);
              setInvalidFields([]);
              setFormValues(policyFormValues(storedPolicies[entry.type]));
            }}
          >
            {labels.editPolicyLabel}
          </Button>
        ),
      },
    ],
    [labels, budget, storedPolicies, registry, killSwitches, canEditPolicy, catalog.pending],
  );

  const switchRows = useMemo<KillSwitchRow[]>(() => {
    const byAgent = new Map(
      killSwitches
        .filter((row) => row.scope === "agent" && row.agentId !== null)
        .map((row) => [row.agentId as string, row]),
    );
    const rows: KillSwitchRow[] = registry.map((agent) => ({
      id: agent.id,
      label: agent.label || agent.slug,
      switch: byAgent.get(agent.id) ?? null,
    }));
    const known = new Set(rows.map((row) => row.id));
    for (const [agentId, row] of byAgent) {
      if (!known.has(agentId)) rows.push({ id: agentId, label: agentId, switch: row });
    }
    return rows;
  }, [registry, killSwitches]);

  if (loading) {
    return <p className="text-sm text-muted-foreground">{labels.loadingLabel}</p>;
  }

  const editingEntry = editingType
    ? (AGENT_CATALOGUE.find((entry) => entry.type === editingType) ?? null)
    : null;
  const editingEffective = editingEntry ? effectivePolicy(budget, editingEntry.type) : null;
  const tenant = tenantSwitch(killSwitches);

  function nextSwitchesPage(): void {
    if (!killSwitchesNextCursor) return;
    void execute({
      action: "loadAgentPolicyKillSwitches",
      params: {
        cursor: killSwitchesNextCursor,
        cursors: [...killSwitchesCursors, killSwitchesNextCursor],
      },
    });
  }

  function previousSwitchesPage(): void {
    if (killSwitchesCursors.length <= 1) return;
    const history = killSwitchesCursors.slice(0, -1);
    void execute({
      action: "loadAgentPolicyKillSwitches",
      params: { cursor: history[history.length - 1] ?? null, cursors: history },
    });
  }

  return (
    <div className="space-y-6">
      {loadError ? (
        <Alert variant="destructive">
          <AlertDescription>{loadError}</AlertDescription>
        </Alert>
      ) : null}
      {error ? (
        <Alert variant="destructive">
          <AlertDescription>{mergeCatalogError(error, loadError)}</AlertDescription>
        </Alert>
      ) : null}
      {success ? (
        <Alert>
          <AlertDescription>{success}</AlertDescription>
        </Alert>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>{labels.spendSectionTitle}</CardTitle>
          <CardDescription>{labels.policySectionDescription}</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-2 text-sm sm:grid-cols-3">
          <div>
            <p className="text-muted-foreground">{labels.spendLabel}</p>
            <p className="font-medium">
              {budget ? budget.spend.toLocaleString() : "—"} /{" "}
              {budget ? budget.policy.monthlyBudget.toLocaleString() : "—"}
            </p>
          </div>
          <div>
            <p className="text-muted-foreground">{labels.budgetStateLabel}</p>
            <p className="font-medium">{budget ? budget.state : "—"}</p>
          </div>
          <div>
            <p className="text-muted-foreground">{labels.periodStartLabel}</p>
            <p className="font-medium">
              {budget ? new Date(budget.periodStart).toLocaleDateString() : "—"}
            </p>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{labels.policySectionTitle}</CardTitle>
          <CardDescription>{labels.policySectionDescription}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {policyWrite === "unavailable" ? (
            <AdminWriteStateNotice state="unavailable" onRetry={retrySession} />
          ) : !canEditPolicy ? (
            <Alert>
              <AlertDescription>{labels.policyForbiddenLabel}</AlertDescription>
            </Alert>
          ) : null}
          <DataTable
            columns={policyColumns}
            rows={[...AGENT_CATALOGUE]}
            rowKey={(entry) => entry.type}
          />

          {editingEntry ? (
            <div className="space-y-4 rounded-lg border p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="font-medium">{editingEntry.label}</h3>
                  <p className="text-sm text-muted-foreground">{editingEntry.summary}</p>
                </div>
                <code className="text-xs">{editingEntry.type}</code>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                {POLICY_FIELDS.map((field) => (
                  <label
                    key={field}
                    htmlFor={`agent-policy-${field}`}
                    className="space-y-1 text-sm"
                  >
                    <span>{POLICY_FIELD_LABEL[field](labels)}</span>
                    <Input
                      id={`agent-policy-${field}`}
                      type="number"
                      min={1}
                      step={1}
                      value={formValues[field]}
                      placeholder={editingEffective ? String(editingEffective[field]) : ""}
                      onChange={(event) => {
                        setFormValues({ ...formValues, [field]: event.target.value });
                        setInvalidFields([]);
                      }}
                    />
                  </label>
                ))}
              </div>
              {invalidFields.length > 0 ? (
                <Alert variant="destructive">
                  <AlertDescription>{labels.invalidPolicyNumberLabel}</AlertDescription>
                </Alert>
              ) : null}
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  disabled={catalog.pending}
                  onClick={() => {
                    const write = policyWriteFromForm(formValues);
                    if (write.kind === "invalid") {
                      setInvalidFields(write.fields);
                      return;
                    }
                    // Both paths are commands; neither sends a nullable policy (DEF-L37-1).
                    void submit(
                      write.kind === "clear"
                        ? {
                            action: "clearAgentPolicy",
                            params: { agentType: editingEntry.type },
                            successMessage: labels.overrideClearedMessage,
                            onSuccess: () => setEditingType(null),
                          }
                        : {
                            action: "saveAgentPolicy",
                            params: { agentType: editingEntry.type, policy: write.policy },
                            successMessage: labels.policySavedMessage,
                            onSuccess: () => setEditingType(null),
                          },
                    );
                  }}
                >
                  {catalog.pending ? labels.savingPolicyLabel : labels.savePolicyLabel}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={
                    catalog.pending || !policyHasOverride(storedPolicies[editingEntry.type])
                  }
                  onClick={() => {
                    void submit({
                      action: "clearAgentPolicy",
                      params: { agentType: editingEntry.type },
                      successMessage: labels.overrideClearedMessage,
                      onSuccess: () => setEditingType(null),
                    });
                  }}
                >
                  {labels.clearOverrideLabel}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={catalog.pending}
                  onClick={() => {
                    setEditingType(null);
                    setInvalidFields([]);
                  }}
                >
                  {labels.cancelLabel}
                </Button>
              </div>
            </div>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{labels.killSwitchesSectionTitle}</CardTitle>
          <CardDescription>{labels.killSwitchesSectionDescription}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {switchesWrite === "unavailable" ? (
            <AdminWriteStateNotice state="unavailable" onRetry={retrySession} />
          ) : null}
          {killSwitchesError ? (
            <Alert>
              <AlertDescription>
                {labels.killSwitchesForbiddenLabel} {killSwitchesError}
              </AlertDescription>
            </Alert>
          ) : null}
          <DataTable
            columns={[
              {
                key: "scope",
                header: labels.killSwitchScopeColumnHeader,
                cell: (row: KillSwitchRow) => row.label,
              },
              {
                key: "state",
                header: labels.killSwitchStateColumnHeader,
                cell: (row: KillSwitchRow) =>
                  // A refused switch read is "unknown", never "off": claiming a stop is clear would be the one lie
                  // this panel must not tell.
                  killSwitchesError ? (
                    ""
                  ) : (
                    <Badge variant={row.switch?.enabled ? "muted" : "outline"}>
                      {row.switch?.enabled ? labels.killSwitchOnLabel : labels.killSwitchOffLabel}
                    </Badge>
                  ),
              },
              {
                key: "reason",
                header: labels.killSwitchReasonColumnHeader,
                cell: (row: KillSwitchRow) => row.switch?.reason ?? "",
              },
              {
                key: "updated",
                header: labels.killSwitchUpdatedColumnHeader,
                cell: (row: KillSwitchRow) =>
                  row.switch
                    ? `${row.switch.updatedBy ?? ""} ${new Date(row.switch.updatedAt).toLocaleString()}`
                    : "",
              },
              {
                key: "actions",
                header: "",
                cell: (row: KillSwitchRow) => (
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      size="sm"
                      disabled={
                        catalog.pending ||
                        !canManageSwitches ||
                        !switchesReadable ||
                        row.switch?.enabled === true
                      }
                      onClick={() => {
                        void submit({
                          action: "setAgentKillSwitch",
                          params: { scope: "agent", agentId: row.id, enabled: true },
                          successMessage: labels.killSwitchEnabledMessage,
                        });
                      }}
                    >
                      {labels.enableSwitchLabel}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={catalog.pending || !canManageSwitches || !row.switch?.enabled}
                      onClick={() => {
                        void submit({
                          action: "setAgentKillSwitch",
                          params: { scope: "agent", agentId: row.id, enabled: false },
                          successMessage: labels.killSwitchClearedMessage,
                        });
                      }}
                    >
                      {labels.clearSwitchLabel}
                    </Button>
                  </div>
                ),
              },
            ]}
            rows={switchRows}
            rowKey={(row) => row.id}
            emptyMessage={labels.emptyKillSwitchesLabel}
          />
          {killSwitches.length > 0 || killSwitchesCursors.length > 1 ? (
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={killSwitchesCursors.length <= 1}
                onClick={previousSwitchesPage}
              >
                {labels.previousLabel}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!killSwitchesNextCursor}
                onClick={nextSwitchesPage}
              >
                {labels.nextLabel}
              </Button>
            </div>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-4">
            <div>
              <p className="text-sm font-medium">{labels.killTenantLabel}</p>
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                {switchesReadable ? (
                  <Badge variant={tenant?.enabled ? "muted" : "outline"}>
                    {tenant?.enabled ? labels.killSwitchOnLabel : labels.killSwitchOffLabel}
                  </Badge>
                ) : null}
                <span>{tenant?.reason ?? ""}</span>
                <span>{tenant ? new Date(tenant.updatedAt).toLocaleString() : ""}</span>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                disabled={
                  catalog.pending ||
                  !canManageSwitches ||
                  !switchesReadable ||
                  tenant?.enabled === true
                }
                onClick={() => {
                  void submit({
                    action: "setAgentKillSwitch",
                    params: { scope: "tenant", enabled: true },
                    successMessage: labels.killSwitchEnabledMessage,
                  });
                }}
              >
                {labels.enableSwitchLabel}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={
                  catalog.pending || !canManageSwitches || !switchesReadable || !tenant?.enabled
                }
                onClick={() => {
                  void submit({
                    action: "setAgentKillSwitch",
                    params: { scope: "tenant", enabled: false },
                    successMessage: labels.killSwitchClearedMessage,
                  });
                }}
              >
                {labels.clearSwitchLabel}
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

/** Column headers double as the editor's field labels: one string per cap, so the table and the form cannot disagree. */
const POLICY_FIELD_LABEL: Record<PolicyField, (labels: AgentPolicyAdminLabels) => string> = {
  runCeiling: (labels) => labels.runCeilingColumnHeader,
  monthlyBudget: (labels) => labels.monthlyBudgetColumnHeader,
  actionsPerRun: (labels) => labels.actionsPerRunColumnHeader,
  runsPerMinute: (labels) => labels.runsPerMinuteColumnHeader,
};
