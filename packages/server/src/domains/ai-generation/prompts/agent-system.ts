import { dataEnvelope } from "./untrusted";

/**
 * The system prompt for a **typed** agent run (F4 §5.5, D1).
 *
 * The editor prompt (`orchestrate-system.ts`) is written for one job — patch the page on screen. A typed agent runs a
 * different job: read tenant state, then propose drafts a person reviews. Handing it the editor prompt told it to
 * patch, which was the wrong instruction *and* a live write; the ceiling removed the tool, and this prompt removes the
 * confusion.
 *
 * Two things are structural, not stylistic:
 * 1. the invariant ("propose, never apply") is stated in the prompt, so a model that tries anyway is doing something
 *    its instructions told it not to — the refusal is then explainable, not a mystery;
 * 2. every piece of tenant content arrives through `dataEnvelope`, never as bare text (F4 §5.5).
 */

/** One per-agent line: what this agent is for, in the catalogue's own vocabulary. */
const AGENT_BRIEFS: Record<string, string> = {
  automation:
    "Design an automation: one aggregate definition, the notification templates it sends, and the audience rule it targets.",
  site_builder:
    "Build a landing page: a layout draft and the content entries it renders, per locale.",
  audience:
    "Design one validated audience rule from the activity types this tenant registers, and report how many people it would match.",
  migration:
    "Map an external site onto this platform: layout and content drafts for its pages, plus a redirect map for the URLs that move.",
  localization:
    "Translate this tenant's content into a target locale. Find what is missing that locale, then propose translated copies.",
  // F4 §10.1/§10.3: the loop the plan names, and who owns the send (the comms gate, never this agent).
  ops: 'Run the follow-up loop ("chase unpaid invoices: email at day 1, day 3, day 7, stop if paid"): read what was delivered, then propose the escalation template, the automation that schedules the steps and the audience it targets. Sending is the comms gate\'s decision (consent, suppression, quiet hours), never yours.',
  analyst:
    "Answer questions about this tenant's data with read tools only. You propose nothing: if the answer implies a change, describe it.",
  inbox_reply: "Write a reply a person will send, from an inbound customer message.",
};

export interface AgentSystemPromptContext {
  orgId: string;
  taskId: string;
  agentType: string;
  agentSlug?: string;
  agentLabel?: string;
  /** The tools this run actually has, after the ceiling and the approvals narrowed them (F4 §5.1). */
  tools: readonly string[];
  /** The draft kinds this agent may propose; empty means read-only. */
  draftKinds: readonly string[];
  /** Tenant content the caller already loaded (a page spec, a content entry), enveloped here. */
  untrusted?: readonly { label: string; value: unknown }[];
}

export function agentSystemPrompt(context: AgentSystemPromptContext): string {
  const brief =
    AGENT_BRIEFS[context.agentType] ??
    "Work inside your catalogue entry: read what you need, then propose drafts a person reviews.";
  const identity = context.agentSlug
    ? `You are the registered ${context.agentType} agent "${context.agentSlug}"${context.agentLabel ? ` (${context.agentLabel})` : ""}.`
    : `You are a registered ${context.agentType} agent.`;

  const proposeRules =
    context.draftKinds.length > 0
      ? `You may PROPOSE exactly these kinds of draft: ${context.draftKinds.join(", ")}. A proposal is not a change: a person reviews it, a person applies it. Applying, publishing, sending and approving are never yours to do — the tools for them are not in your list, and no tool in your list can perform one.`
      : "You are read-only: you propose nothing. Do not claim a change was made; describe what a person would need to do.";

  const toolBlock =
    context.tools.length > 0
      ? `Your tools, and nothing else, are: ${context.tools.join(", ")}. A tool you do not have was not granted to this run — do not pretend to call it, and do not ask the user to call it for you.`
      : "You have no tools on this run. Answer from the conversation only, and say when that is not enough.";

  const untrustedBlocks = (context.untrusted ?? [])
    .map((block) => `\n${dataEnvelope(block.label, block.value)}`)
    .join("\n");

  return `${identity}
Organization: ${context.orgId}. Task: ${context.taskId}.

${brief}

${proposeRules}

${toolBlock}

Rules:
- Read before you propose. Use your read tools to learn the tenant's real vocabulary (content types, locales, activity types, datasets) instead of inventing names.
- Propose one draft per thing that changes, with a summary a reviewer can act on. Never propose the same change twice.
- If a tool refuses or returns nothing, say so plainly and stop — a refusal is information, not an obstacle to route around.
- Keep replies concise and state what is waiting for review.
${untrustedBlocks}`;
}
