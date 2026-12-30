import { useStateValue } from "@json-render/react";
import { agentDisplayName } from "@noname/contracts";
import { useEffect, useMemo, useState } from "react";
import type { RegisteredAgent } from "../../../auth/agents";
import type { ScopeCatalogEntry } from "../../../auth/document-scope";
import { Alert, AlertDescription } from "../../../components/ui/alert";
import { Button } from "../../../components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "../../../components/ui/card";
import { Label } from "../../../components/ui/label";
import { ADMIN_STATE } from "../../../core/admin-state";
import { useMountAction } from "../../../core/components/MountAction";
import type { ComponentCtx } from "../../../core/components/types";
import { useCatalogSubmit } from "../../../core/use-catalog-submit";
import { flattenFoldersForSelect, indentFolderLabel } from "../../folder-tree";
import type { AgentAccessLabels } from "./agent-access-labels";

/**
 * Folder access for an agent. Drafts still need a human to apply them and agents never publish; the grant only
 * chooses where the agent may propose changes.
 */
export function AgentAccessForm({ props }: ComponentCtx<AgentAccessLabels>) {
  const labels = props;
  const catalog = useCatalogSubmit();
  const { submit, error, success, pending, reset } = catalog;
  useMountAction("loadAgentsAdmin");
  useMountAction("listScopeCollections");

  const registryValue = useStateValue(ADMIN_STATE.agents.registry) as RegisteredAgent[] | undefined;
  const registry = useMemo(() => registryValue ?? [], [registryValue]);
  const loading = (useStateValue(ADMIN_STATE.agents.loading) as boolean | undefined) ?? true;
  const folders = useStateValue(ADMIN_STATE.scope.collections) as ScopeCatalogEntry[] | undefined;
  const folderCatalog = useMemo(
    () =>
      (folders ?? [])
        .filter((entry): entry is ScopeCatalogEntry & { id: string } => Boolean(entry.id))
        .map((entry) => ({
          id: entry.id,
          slug: entry.slug,
          label: entry.label,
          parentId: entry.parentId ?? null,
        })),
    [folders],
  );
  const folderOptions = useMemo(() => flattenFoldersForSelect(folderCatalog), [folderCatalog]);
  const [selectedAgentId, setSelectedAgentId] = useState("");
  const [folderSlug, setFolderSlug] = useState("");

  useEffect(() => {
    if (registry.length === 0) {
      setSelectedAgentId("");
      return;
    }
    if (!selectedAgentId || !registry.some((agent) => agent.id === selectedAgentId)) {
      setSelectedAgentId(registry[0]?.id ?? "");
    }
  }, [registry, selectedAgentId]);

  return (
    <Card>
      <CardHeader>
        <CardTitle>{labels.accessSectionTitle}</CardTitle>
        <CardDescription>{labels.accessDescription}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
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
        {loading ? (
          <p className="text-sm text-muted-foreground">{labels.loadingLabel}</p>
        ) : registry.length === 0 ? (
          <p className="rounded-lg border bg-card p-4 text-sm text-muted-foreground">
            {labels.emptyRegistryMessage}
          </p>
        ) : (
          <>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="agent-access-agent">{labels.agentLabel}</Label>
                <select
                  id="agent-access-agent"
                  className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm"
                  value={selectedAgentId}
                  onChange={(event) => setSelectedAgentId(event.target.value)}
                >
                  <option value="">{labels.agentNoneSelectedLabel}</option>
                  {registry.map((agent) => (
                    <option key={agent.id} value={agent.id}>
                      {agentDisplayName(agent)}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-2">
                <Label htmlFor="agent-access-folder">{labels.folderSelectLabel}</Label>
                <select
                  id="agent-access-folder"
                  className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm"
                  value={folderSlug}
                  onChange={(event) => setFolderSlug(event.target.value)}
                >
                  <option value="">{labels.folderNoneSelectedLabel}</option>
                  {folderCatalog.map((folder) => {
                    const depth =
                      folderOptions.find((option) => option.id === folder.id)?.depth ?? 0;
                    return (
                      <option key={folder.id} value={folder.slug}>
                        {indentFolderLabel(folder.label, depth)}
                      </option>
                    );
                  })}
                </select>
              </div>
            </div>
            <Button
              type="button"
              disabled={pending || !selectedAgentId || !folderSlug}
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
          </>
        )}
      </CardContent>
    </Card>
  );
}
