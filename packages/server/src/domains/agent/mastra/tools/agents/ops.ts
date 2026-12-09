import { agentModule } from "../registry";

/**
 * The **ops** agent (F4 §10) — the follow-up loop.
 *
 * The job, in the plan's own words: *"chase unpaid invoices: email at day 1, day 3, day 7, stop if paid"* — one
 * question that becomes three drafts, because a loop is three things a person can review separately:
 *
 * | tool | draft | what it becomes |
 * |---|---|---|
 * | `generateTemplateDraft` | `template` | the email (validated by the notification loader before it is proposed) |
 * | `generateAggregateTypeDraft` | `aggregate_type` | the automation that schedules the steps (the plan's pre-L34 draft kind; the tool id is the L34 rename) |
 * | `generateAudienceDraft` | `audience` | who gets it (validated against this tenant's registered activity types) |
 *
 * Two reads keep the proposals about *this* tenant instead of invented: `readReportDataset` (`comms.deliveries`,
 * `commerce.orders` — what was delivered) and `readDeliveries` ("did they get it"). Both are org-scoped by
 * construction and carry the delegator's grant, so a run reads no more than the person who started it.
 *
 * Three properties are structural, not stylistic:
 *
 * 1. **No tool in this module writes live state.** The propose tools create `agent_drafts` rows and nothing else. The
 *    sends are the comms gate's decision (consent, suppression, quiet hours), publishing/enabling the automation is the
 *    human transition on the applied definition, and `apply` is a separate reviewer action. `catalogue-live-write-tools`
 *    pins the ceiling; `ops.test.ts` pins this module's declaration.
 * 2. **The declaration is the catalogue line, declared literally** (P2 S5). A list derived from `AGENT_CATALOGUE`
 *    through the fixture made the equality test compare the contract with itself; the literal list below makes a
 *    catalogue edit and this file two things a test can hold apart.
 * 3. **Registration is not an import from `registry.ts`.** The aggregator `tools/modules.ts` imports the registry first
 *    and this module second, then calls `registerAgentModule(opsModule)`. The reverse edge is the ESM cycle that threw
 *    `ReferenceError: Cannot access 'AGENT_TOOL_IMPLEMENTATIONS' before initialization` (fixed at `90709b04`).
 *
 * The instruction the run actually receives lives where every typed agent's brief lives
 * (`ai-generation/prompts/agent-system.ts`, `AGENT_BRIEFS.ops`); duplicating it here would be the second source of
 * instructions, which is the drift this file's whole shape avoids. `ops.test.ts` asserts that brief carries §10.1's
 * loop and §10.3's "sending is the comms gate's decision".
 */

/** The ops agent's catalogue tools, sorted: the `ops` entry's `tools`, verbatim. */
export const OPS_TOOL_IDS = [
  "generateAggregateTypeDraft",
  "generateAudienceDraft",
  "generateTemplateDraft",
  "readDeliveries",
  "readReportDataset",
] as const;

export const opsModule = agentModule(["ops"], OPS_TOOL_IDS);
