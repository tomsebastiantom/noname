/**
 * AR-AA-NOTIFY: the event and template vocabulary for "an agent run's drafts are ready for review".
 *
 * The committed review request is the fact; who receives the notification is resolved in the
 * composition hook (identity roster + registered-agent owner), so this module carries no storage,
 * identity or authority reads.
 */
export interface AgentReviewRequestedDraft {
  kind: string;
}

export interface AgentReviewRequestedEvent {
  orgId: string;
  runId: string;
  requestId: string;
  requestedBy: string;
  requestedAt: Date;
  note: string | null;
  /** The run prompt is the human title for the review request. */
  taskPrompt: string;
  registeredAgentId: string | null;
  drafts: readonly AgentReviewRequestedDraft[];
}

export type AgentReviewRequestedHook = (event: AgentReviewRequestedEvent) => Promise<void>;

export interface AgentReviewNotifyVariablesInput {
  event: AgentReviewRequestedEvent;
  recipientName: string;
  requester: string;
}

/** Neutral copy for the requester variable when the roster has no display name or email. */
export const AGENT_REVIEW_UNKNOWN_REQUESTER = "A reviewer";

/**
 * The template variable set, in one place so the hook and the seeded email/in-app copy use the
 * same names. `prompt` mirrors `runTitle` for templates that name the run prompt.
 */
export function agentReviewNotifyVariables(
  input: AgentReviewNotifyVariablesInput,
): Record<string, string> {
  const runTitle = input.event.taskPrompt.trim() || "Agent run";
  const draftKinds = [
    ...new Set(input.event.drafts.map((draft) => draft.kind).filter((kind) => kind.length > 0)),
  ].sort();
  return {
    name: input.recipientName.trim() || "there",
    requester: input.requester.trim() || AGENT_REVIEW_UNKNOWN_REQUESTER,
    runTitle,
    prompt: runTitle,
    draftCount: String(input.event.drafts.length),
    draftKinds: draftKinds.join(", "),
    note: input.event.note?.trim() ?? "",
  };
}
