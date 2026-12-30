import { useActions, useStateValue } from "@json-render/react";
import { agentDisplayName } from "@noname/contracts";
import { useEffect, useMemo, useState } from "react";
import { routeAccessState, useAdminSession } from "../../../auth/admin-access";
import type { RegisteredAgent } from "../../../auth/agents";
import type { ScopeCatalogEntry } from "../../../auth/document-scope";
import { PERMISSIONS, sessionHasPermission } from "../../../auth/team-users";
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
import { AdminWriteScope } from "../shared/AdminWriteScope";
import type { AgentAccessLabels } from "./agent-access-labels";

type AgentAccessFormBodyProps = ComponentCtx<AgentAccessLabels> & {
  canManageAnyAgent: boolean;
  currentUserId: string | null;
};

function AgentAccessFormBody({
  props,
  canManageAnyAgent,
  currentUserId,
}: AgentAccessFormBodyProps) {
  const labels = props;
  const { execute } = useActions();
  const catalog = useCatalogSubmit();
  const { submit, error, success, pending, reset } = catalog;
  useMountAction("loadAgentsAdmin");
  useMountAction("listScopeCollections");

  const registryValue = useStateValue(ADMIN_STATE.agents.registry) as RegisteredAgent[] | undefined;
  const registry = useMemo(() => registryValue ?? [], [registryValue]);
  const loading = (useStateValue(ADMIN_STATE.agents.loading) as boolean | undefined) ?? true;
  const registryLoading =
    (useStateValue(ADMIN_STATE.agents.registryLoading) as boolean | undefined) ?? false;
  const registryNextCursor = useStateValue(ADMIN_STATE.agents.registryNextCursor) as
    string | null | undefined;
  const registryCursors = (useStateValue(ADMIN_STATE.agents.registryCursors) as
    Array<string | null> | undefined) ?? [null];
  const registryError = useStateValue(ADMIN_STATE.agents.registryError) as
    string | null | undefined;
  const readError = registryError;
  const folders = useStateValue(ADMIN_STATE.scope.collections) as ScopeCatalogEntry[] | undefined;
  const scopeLoading = (useStateValue(ADMIN_STATE.scope.loading) as boolean | undefined) ?? false;
  const scopeError = useStateValue(ADMIN_STATE.scope.error) as string | null | undefined;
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
  const agentsBusy = loading || registryLoading;
  const selectedAgent = registry.find((agent) => agent.id === selectedAgentId) ?? null;
  const canGrantSelectedAgent =
    canManageAnyAgent ||
    (selectedAgent !== null &&
      currentUserId !== null &&
      selectedAgent.ownerUserId === currentUserId);

  useEffect(() => {
    if (registry.length === 0) {
      setSelectedAgentId("");
      return;
    }
    if (!selectedAgentId || !registry.some((agent) => agent.id === selectedAgentId)) {
      setSelectedAgentId(registry[0]?.id ?? "");
    }
  }, [registry, selectedAgentId]);

  function previousRegistryPage(): void {
    if (registryCursors.length <= 1) return;
    void execute({ action: "previousAgentRegistryPage" });
  }

  function nextRegistryPage(): void {
    if (!registryNextCursor) return;
    void execute({ action: "nextAgentRegistryPage" });
  }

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
        {readError ? (
          <Alert variant="destructive">
            <AlertDescription className="flex flex-wrap items-center gap-3">
              <span>{readError}</span>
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
        ) : agentsBusy ? (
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
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={registryLoading || registryCursors.length <= 1}
                    onClick={previousRegistryPage}
                  >
                    {labels.previousLabel}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={registryLoading || !registryNextCursor}
                    onClick={nextRegistryPage}
                  >
                    {labels.nextLabel}
                  </Button>
                </div>
              </div>
              <div className="space-y-2">
                <Label htmlFor="agent-access-folder">{labels.folderSelectLabel}</Label>
                <select
                  id="agent-access-folder"
                  className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm"
                  value={folderSlug}
                  onChange={(event) => setFolderSlug(event.target.value)}
                  disabled={scopeLoading || Boolean(scopeError)}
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
                {scopeLoading ? (
                  <p className="text-xs text-muted-foreground">{labels.folderLoadingLabel}</p>
                ) : !scopeError && folderCatalog.length === 0 ? (
                  <p className="text-xs text-muted-foreground">{labels.foldersEmptyMessage}</p>
                ) : null}
              </div>
            </div>
            {scopeError ? (
              <Alert variant="destructive">
                <AlertDescription className="flex flex-wrap items-center gap-3">
                  <span>{labels.foldersLoadFailedMessage}</span>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => void execute({ action: "listScopeCollections" })}
                  >
                    {labels.retryLabel}
                  </Button>
                </AlertDescription>
              </Alert>
            ) : null}
            {selectedAgent && !canGrantSelectedAgent ? (
              <p className="text-xs text-muted-foreground">{labels.grantOwnerOnlyLabel}</p>
            ) : null}
            <Button
              type="button"
              disabled={
                pending ||
                !selectedAgentId ||
                !folderSlug ||
                !canGrantSelectedAgent ||
                scopeLoading ||
                Boolean(scopeError)
              }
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

/**
 * Folder access for an agent. The wrapper owns the same shared session/write gate as the rest of Agents; read
 * failures stay visible and retryable instead of turning into an empty-picker message. Drafts still need a human
 * to apply them, and agents never publish.
 */
export function AgentAccessForm(props: ComponentCtx<AgentAccessLabels>) {
  const { loading, session, retry } = useAdminSession();
  const writeState = routeAccessState("agents_access", loading, session);
  const canManageAnyAgent = sessionHasPermission(session, PERMISSIONS.AUTH_MANAGE);
  const currentUserId = session?.userId ?? null;
  return (
    <AdminWriteScope state={writeState} onRetry={retry}>
      <AgentAccessFormBody
        {...props}
        canManageAnyAgent={canManageAnyAgent}
        currentUserId={currentUserId}
      />
    </AdminWriteScope>
  );
}
