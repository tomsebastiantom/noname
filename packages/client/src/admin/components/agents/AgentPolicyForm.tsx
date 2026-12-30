import { useStateValue } from "@json-render/react";
import { AGENT_CATALOGUE, type AgentPolicies } from "@noname/contracts";
import { useMemo, useState } from "react";
import { permissionAccessState, useAdminSession } from "../../../auth/admin-access";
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
  effectivePolicy,
  POLICY_FIELDS,
  type PolicyField,
  type PolicyFormValues,
  policyFormValues,
  policyHasOverride,
  policyWriteFromForm,
} from "./agent-policy-model";

/**
 * The action limit an executor enforces for each agent type. The override is stored per type, not per
 * registration; the UI names that scope instead of implying a per-agent limit. The two stop controls moved to the
 * Agents workspace because they are operational safety actions, not limit values.
 */
export function AgentPolicyForm({ props }: ComponentCtx<AgentPolicyAdminLabels>) {
  const labels = props;
  const catalog = useCatalogSubmit();
  const { submit, error, success } = catalog;
  const { loading: sessionLoading, session, retry: retrySession } = useAdminSession();

  const storedPoliciesValue = useStateValue(ADMIN_STATE.agentPolicy.storedPolicies) as
    AgentPolicies | undefined;
  const storedPolicies = useMemo(() => storedPoliciesValue ?? {}, [storedPoliciesValue]);
  const loading = (useStateValue(ADMIN_STATE.agentPolicy.loading) as boolean | undefined) ?? true;
  const loadError = useStateValue(ADMIN_STATE.agentPolicy.error) as string | null | undefined;

  const [editingType, setEditingType] = useState<string | null>(null);
  const [formValues, setFormValues] = useState<PolicyFormValues>(policyFormValues(null));
  const [invalidFields, setInvalidFields] = useState<PolicyField[]>([]);

  const policyWrite = permissionAccessState(sessionLoading, session, PERMISSIONS.AUTH_MANAGE);
  const canEditPolicy = policyWrite === "allowed";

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
        key: "actionsPerRun",
        header: labels.actionsPerRunColumnHeader,
        cell: (entry: (typeof AGENT_CATALOGUE)[number]) =>
          effectivePolicy(storedPolicies, entry.type).actionsPerRun ?? "—",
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
    [labels, storedPolicies, canEditPolicy, catalog.pending],
  );

  if (loading) {
    return <p className="text-sm text-muted-foreground">{labels.loadingLabel}</p>;
  }

  const editingEntry = editingType
    ? (AGENT_CATALOGUE.find((entry) => entry.type === editingType) ?? null)
    : null;
  const editingEffective = editingEntry ? effectivePolicy(storedPolicies, editingEntry.type) : null;

  return (
    <div className="space-y-6">
      {loadError ? (
        <Alert variant="destructive">
          <AlertDescription>{loadError}</AlertDescription>
        </Alert>
      ) : null}
      {error ? (
        <Alert variant="destructive">
          <AlertDescription>{mergeCatalogError(error, loadError ?? null)}</AlertDescription>
        </Alert>
      ) : null}
      {success ? (
        <Alert>
          <AlertDescription>{success}</AlertDescription>
        </Alert>
      ) : null}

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
                    <span>{labels.actionsPerRunColumnHeader}</span>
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
    </div>
  );
}
