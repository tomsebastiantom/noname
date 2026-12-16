import { ADMIN_STATE } from "../admin-state";

type Binding = { action: string; params: Record<string, unknown> };

/**
 * One Save / Save-and-Publish click from the editor (S1).
 *
 * A json-render action records its failure in state and resolves normally — its result is not handed back. So this
 * caller reads the live state snapshot after the save: a refused save (invalid document, a compiled workflow, a lost
 * race) must stop there. Publishing would otherwise freeze the *previously stored* draft and report success for an
 * edit the server never accepted.
 *
 * Returns what happened so the caller (and its tests) can name the outcome; the UI copy comes from the action's state.
 */
export async function saveDraftCommand(
  execute: (binding: Binding) => Promise<unknown>,
  read: (path: string) => unknown,
  workflowId: string,
  document: Record<string, unknown>,
  publish: boolean,
): Promise<"saveRefused" | "saved" | "published"> {
  await execute({ action: "saveWorkflowDraft", params: { workflowId, document } });
  if (read(ADMIN_STATE.workflows.error)) return "saveRefused";
  if (!publish) return "saved";
  await execute({ action: "publishWorkflow", params: { workflowId } });
  return "published";
}
