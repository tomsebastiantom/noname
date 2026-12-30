import { useActions, useStateValue } from "@json-render/react";
import { AGENT_CATALOGUE, agentCatalogueEntry, agentDisplayName } from "@noname/contracts";
import { useState } from "react";
import type { AgentKillSwitch, RegisteredAgent } from "../../../auth/agents";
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
import { Label } from "../../../components/ui/label";
import { ADMIN_STATE } from "../../../core/admin-state";
import type { CatalogSubmit } from "../../../core/use-catalog-submit";
import { AdminListState } from "../shared/AdminListState";
import { DataTable, type DataTableColumn } from "../shared/DataTable";
import { UserIdentity } from "../shared/UserIdentity";
import type { AgentsAdminLabels } from "./agents-admin-labels";

type RegistryCardProps = {
  labels: AgentsAdminLabels;
  registry: RegisteredAgent[];
  catalog: CatalogSubmit;
  canManageStops: boolean;
  registryNextCursor: string | null | undefined;
  registryCursors: Array<string | null>;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  onNextRegistryPage: () => void;
  onPreviousRegistryPage: () => void;
};

type AddAgentFormProps = {
  labels: AgentsAdminLabels;
  catalog: CatalogSubmit;
  onClose: () => void;
};

function AddAgentForm({ labels, catalog, onClose }: AddAgentFormProps) {
  const [slug, setSlug] = useState("");
  const [label, setLabel] = useState("");
  const [agentType, setAgentType] = useState("");

  return (
    <div className="space-y-4 rounded-lg border p-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="agent-slug">{labels.slugLabel}</Label>
          <Input
            id="agent-slug"
            value={slug}
            onChange={(event) => setSlug(event.target.value)}
            placeholder={labels.slugPlaceholder}
          />
          <p className="text-xs text-muted-foreground">{labels.slugHint}</p>
        </div>
        <div className="space-y-2">
          <Label htmlFor="agent-label">{labels.labelLabel}</Label>
          <Input
            id="agent-label"
            value={label}
            onChange={(event) => setLabel(event.target.value)}
            placeholder={labels.labelPlaceholder}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="agent-type">{labels.agentTypeLabel}</Label>
          <select
            id="agent-type"
            className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm"
            value={agentType}
            onChange={(event) => setAgentType(event.target.value)}
          >
            <option value="">{labels.agentTypePlaceholder}</option>
            {AGENT_CATALOGUE.map((entry) => (
              <option key={entry.type} value={entry.type}>
                {entry.label}
              </option>
            ))}
          </select>
          <p className="text-xs text-muted-foreground">{labels.agentTypeHint}</p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          disabled={catalog.pending || !slug.trim() || !agentType}
          onClick={() => {
            catalog.reset();
            void catalog.submit({
              action: "registerAgent",
              params: {
                slug: slug.trim(),
                ...(label.trim() ? { label: label.trim() } : {}),
                agentType,
              },
              successMessage: labels.registerSuccessMessage,
              onSuccess: onClose,
            });
          }}
        >
          {catalog.pending ? labels.registeringLabel : labels.registerLabel}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={catalog.pending}
          onClick={onClose}
        >
          {labels.cancelAddAgentLabel}
        </Button>
      </div>
    </div>
  );
}

/**
 * The worker inventory. Registering is a secondary admin action, so the form opens only from the Add button;
 * folder access lives on its own tab. Per-agent stop controls show only for a viewer with agent management.
 */
export function RegistryCard({
  labels,
  registry,
  catalog,
  canManageStops,
  registryNextCursor,
  registryCursors,
  loading,
  error,
  onRetry,
  onNextRegistryPage,
  onPreviousRegistryPage,
}: RegistryCardProps) {
  const { execute } = useActions();
  const [adding, setAdding] = useState(false);
  const switches =
    (useStateValue(ADMIN_STATE.agentPolicy.killSwitches) as AgentKillSwitch[] | undefined) ?? [];
  const switchesError = useStateValue(ADMIN_STATE.agentPolicy.killSwitchesError) as
    string | null | undefined;
  const switchesLoading =
    (useStateValue(ADMIN_STATE.agentPolicy.killSwitchesLoading) as boolean | undefined) ??
    canManageStops;
  const tenantStopped = switches.some((row) => row.scope === "tenant" && row.enabled);

  const registryColumns: DataTableColumn<RegisteredAgent>[] = [
    { key: "label", header: labels.labelColumnHeader, cell: (row) => agentDisplayName(row) },
    {
      key: "agentType",
      header: labels.agentTypeColumnHeader,
      cell: (row) => {
        const entry = row.agentType ? agentCatalogueEntry(row.agentType) : null;
        if (entry) return entry.label;
        return (
          <span className="text-xs text-muted-foreground">
            {row.agentType ?? labels.agentTypeUnconfiguredLabel}
          </span>
        );
      },
    },
    {
      key: "owner",
      header: labels.ownerColumnHeader,
      cell: (row) => (
        <UserIdentity
          userId={row.ownerUserId}
          owner={row.owner}
          unknownUserLabel={labels.unknownUserLabel}
          copyUserIdLabel={labels.copyUserIdLabel}
        />
      ),
    },
  ];

  if (canManageStops) {
    registryColumns.push({
      key: "runControl",
      header: labels.runControlColumnHeader,
      cell: (row) => {
        const agentSwitch = switches.find(
          (entry) => entry.scope === "agent" && entry.agentId === row.id,
        );
        // The registry row's `paused` is derived by the server from the switch table for this page's
        // agent ids. It stays true even when the switch list's first page does not contain this agent.
        const stopped = row.paused === true;
        const unavailable = switchesError !== null || switchesLoading;
        return (
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={stopped ? "muted" : "outline"} title={agentSwitch?.reason ?? undefined}>
              {stopped ? labels.stoppedLabel : labels.runningLabel}
            </Badge>
            {tenantStopped ? null : (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={catalog.pending || unavailable}
                onClick={() => {
                  const nextStopped = !stopped;
                  if (
                    nextStopped &&
                    !window.confirm(
                      labels.stopAgentRunsConfirmTemplate.replace("{agent}", agentDisplayName(row)),
                    )
                  ) {
                    return;
                  }
                  void catalog.submit({
                    action: "setAgentKillSwitch",
                    params: { scope: "agent", agentId: row.id, enabled: nextStopped },
                    successMessage: nextStopped
                      ? labels.stopEnabledMessage
                      : labels.stopClearedMessage,
                    onSuccess: () => {
                      // The switch action refreshes the switch list; the row's paused fact comes from a fresh
                      // registry read so this page stays truthful even when its agent is beyond page one.
                      void execute({ action: "loadAgentsAdmin" });
                    },
                  });
                }}
              >
                {stopped ? labels.resumeThisAgentRunsLabel : labels.stopThisAgentRunsLabel}
              </Button>
            )}
          </div>
        );
      },
    });
  }

  registryColumns.push({
    key: "actions",
    header: "",
    cell: (row) => (
      <div className="flex flex-wrap gap-2">
        {/* "Mint token" stays out of the UI until an external consumer exists. */}
        <Button
          type="button"
          size="sm"
          variant="destructive"
          disabled={catalog.pending}
          onClick={() => {
            if (!window.confirm(labels.deleteConfirm.replace("{slug}", agentDisplayName(row))))
              return;
            catalog.reset();
            void catalog.submit({
              action: "deleteRegisteredAgent",
              params: { agentId: row.id },
              successMessage: labels.deleteSuccessMessage,
            });
          }}
        >
          {labels.deleteLabel}
        </Button>
      </div>
    ),
  });

  return (
    <Card>
      <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <CardTitle>{labels.registrySectionTitle}</CardTitle>
          <CardDescription>{labels.registrySectionDescription}</CardDescription>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={catalog.pending}
          onClick={() => {
            catalog.reset();
            setAdding(true);
          }}
        >
          {labels.addAgentButtonLabel}
        </Button>
      </CardHeader>
      <CardContent className="space-y-4">
        {adding ? (
          <AddAgentForm labels={labels} catalog={catalog} onClose={() => setAdding(false)} />
        ) : null}

        <AdminListState
          loading={loading}
          error={error}
          itemCount={registry.length}
          loadingLabel={labels.loadingLabel}
          retryLabel={labels.retryLabel}
          onRetry={onRetry}
          emptyMessage={labels.emptyRegistryMessage}
          pagination={
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={loading || registryCursors.length <= 1}
                onClick={onPreviousRegistryPage}
              >
                {labels.previousLabel}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={loading || !registryNextCursor}
                onClick={onNextRegistryPage}
              >
                {labels.nextLabel}
              </Button>
            </div>
          }
        >
          <DataTable columns={registryColumns} rows={registry} rowKey={(row) => row.id} />
        </AdminListState>
      </CardContent>
    </Card>
  );
}
