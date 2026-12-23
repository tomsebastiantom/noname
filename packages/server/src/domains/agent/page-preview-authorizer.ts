import type { PermissionKey } from "@noname/auth";
import type { PreviewPageDraft } from "@noname/contracts/edge";
import type { AgentRegistryStorage } from "./adapters/registry-postgres";
import type { AgentDraftService } from "./draft/service";
import type { AgentPagePublisher } from "./page-publish";
import type { AgentService } from "./ports";
import { canReviewAgentTask } from "./task-review-guard";

export interface AgentPagePreviewAuthorizerDeps {
  service: Pick<AgentService, "get">;
  drafts: Pick<AgentDraftService, "list">;
  registryStorage: AgentRegistryStorage;
  publisher: Pick<AgentPagePublisher, "resolvePreviewPage">;
}

/**
 * Authorize a page-draft preview session for one run. The caller must be the run's starter or a
 * reviewer of the run; the page publisher then resolves the applied layout/content refs and the
 * planned address from the run itself, so a caller cannot point the preview cookie at arbitrary
 * draft documents.
 */
export function createAgentPagePreviewAuthorizer(deps: AgentPagePreviewAuthorizerDeps) {
  return async (input: {
    orgId: string;
    userId: string;
    permissions: readonly PermissionKey[];
    pageDraft: PreviewPageDraft;
  }): Promise<PreviewPageDraft | null> => {
    const task = await deps.service.get(input.orgId, input.pageDraft.runId);
    if (!task) return null;
    const reviewer = await canReviewAgentTask(
      deps.registryStorage,
      input.orgId,
      task,
      input.userId,
      [...input.permissions],
    );
    if (!reviewer && task.createdBy?.actorId !== input.userId) return null;
    const page = await deps.drafts.list(
      input.orgId,
      { taskId: task.id },
      { limit: 100, position: null },
    );
    return deps.publisher.resolvePreviewPage({
      orgId: input.orgId,
      task,
      drafts: page.items,
    });
  };
}
