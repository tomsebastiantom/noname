import {
  AGENT_CATALOGUE,
  agentDisplayName,
  agentLocalSlug,
  agentOptionLabel,
} from "@noname/contracts";
import type { RegisteredAgent } from "../../../auth/agents";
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
import type { CatalogSubmit } from "../../../core/use-catalog-submit";
import type { FolderCatalogEntry, FolderSelectOption } from "../../folder-tree";
import { indentFolderLabel } from "../../folder-tree";
import { AdminListState } from "../shared/AdminListState";
import { DataTable, type DataTableColumn } from "../shared/DataTable";
import { UserIdentity } from "../shared/UserIdentity";
import type { AgentsAdminLabels } from "./agents-admin-labels";

type RegistryCardProps = {
  labels: AgentsAdminLabels;
  registry: RegisteredAgent[];
  catalog: CatalogSubmit;
  slug: string;
  setSlug: (value: string) => void;
  label: string;
  setLabel: (value: string) => void;
  agentType: string;
  setAgentType: (value: string) => void;
  selectedAgentId: string;
  setSelectedAgentId: (value: string) => void;
  folderSlug: string;
  setFolderSlug: (value: string) => void;
  folderCatalog: FolderCatalogEntry[];
  folderOptions: FolderSelectOption[];
  registryNextCursor: string | null | undefined;
  registryCursors: Array<string | null>;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  onNextRegistryPage: () => void;
  onPreviousRegistryPage: () => void;
};

export function RegistryCard({
  labels,
  registry,
  catalog,
  slug,
  setSlug,
  label,
  setLabel,
  agentType,
  setAgentType,
  selectedAgentId,
  setSelectedAgentId,
  folderSlug,
  setFolderSlug,
  folderCatalog,
  folderOptions,
  registryNextCursor,
  registryCursors,
  loading,
  error,
  onRetry,
  onNextRegistryPage,
  onPreviousRegistryPage,
}: RegistryCardProps) {
  const { submit, pending, reset } = catalog;

  const registryColumns: DataTableColumn<RegisteredAgent>[] = [
    { key: "slug", header: labels.slugColumnHeader, cell: (row) => agentLocalSlug(row.slug) },
    { key: "label", header: labels.labelColumnHeader, cell: (row) => row.label },
    {
      key: "agentType",
      header: labels.agentTypeColumnHeader,
      cell: (row) => (
        <span className={row.agentType ? "" : "text-xs text-muted-foreground"}>
          {row.agentType ?? labels.agentTypeUntypedLabel}
        </span>
      ),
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
    {
      key: "actions",
      header: "",
      cell: (row) => (
        <div className="flex flex-wrap gap-2">
          {/*
            "Mint token" is intentionally not exposed in the UI (2026-11-12). The endpoint stays for programmatic
            use, but it hands out a copyable bearer credential that outlives the browser session and nothing in
            the product consumes it today. Re-expose only when a real external consumer exists — see
            docs/2026-11-07/AGENT-IDENTITY-MIGRATION.md §"Mint endpoint".
          */}
          <Button
            type="button"
            size="sm"
            variant="destructive"
            disabled={pending}
            onClick={() => {
              if (!window.confirm(labels.deleteConfirm.replace("{slug}", agentDisplayName(row))))
                return;
              reset();
              void submit({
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
    },
  ];

  return (
    <Card>
      <CardHeader>
        <CardTitle>{labels.registrySectionTitle}</CardTitle>
        <CardDescription>{labels.registrySectionDescription}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="agent-slug">{labels.slugLabel}</Label>
            <Input
              id="agent-slug"
              value={slug}
              onChange={(e) => setSlug(e.target.value)}
              placeholder={labels.slugPlaceholder}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="agent-label">{labels.labelLabel}</Label>
            <Input
              id="agent-label"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder={labels.labelPlaceholder}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="agent-type">{labels.agentTypeLabel}</Label>
            <select
              id="agent-type"
              className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm"
              value={agentType}
              onChange={(e) => setAgentType(e.target.value)}
            >
              <option value="">{labels.agentTypeUntypedLabel}</option>
              {AGENT_CATALOGUE.map((entry) => (
                <option key={entry.type} value={entry.type}>
                  {entry.label}
                </option>
              ))}
            </select>
            <p className="text-xs text-muted-foreground">{labels.agentTypePlaceholder}</p>
          </div>
        </div>
        <Button
          type="button"
          disabled={pending || !slug.trim()}
          onClick={() => {
            reset();
            void submit({
              action: "registerAgent",
              params: {
                slug: slug.trim(),
                label: label.trim() || undefined,
                agentType: agentType || undefined,
              },
              successMessage: labels.registerSuccessMessage,
              onSuccess: () => {
                setSlug("");
                setLabel("");
                setAgentType("");
              },
            });
          }}
        >
          {pending ? labels.registeringLabel : labels.registerLabel}
        </Button>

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

        {registry.length > 0 ? (
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="agent-picker">{labels.grantFolderLabel}</Label>
              <select
                id="agent-picker"
                className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm"
                value={selectedAgentId}
                onChange={(e) => setSelectedAgentId(e.target.value)}
              >
                {registry.map((agent) => (
                  <option key={agent.id} value={agent.id}>
                    {agentOptionLabel(agent)}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="folder-picker">{labels.folderSelectLabel}</Label>
              <select
                id="folder-picker"
                className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm"
                value={folderSlug}
                onChange={(e) => setFolderSlug(e.target.value)}
              >
                <option value="">—</option>
                {folderCatalog.map((folder) => {
                  const depth = folderOptions.find((opt) => opt.id === folder.id)?.depth ?? 0;
                  return (
                    <option key={folder.id} value={folder.slug}>
                      {indentFolderLabel(folder.label, depth)}
                    </option>
                  );
                })}
              </select>
            </div>
          </div>
        ) : null}
        {selectedAgentId && folderSlug ? (
          <Button
            type="button"
            variant="secondary"
            disabled={pending}
            onClick={() => {
              reset();
              void submit({
                action: "grantAgentCollectionEditor",
                params: { agentId: selectedAgentId, collectionSlug: folderSlug },
                successMessage: labels.grantFolderSuccessMessage,
              });
            }}
          >
            {labels.grantFolderLabel}
          </Button>
        ) : null}
      </CardContent>
    </Card>
  );
}
