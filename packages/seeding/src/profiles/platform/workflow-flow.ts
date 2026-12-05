import { NOTIFICATION_TRIGGERS } from "@noname/fixtures/notifications";
import { canonicalJson } from "../../../../server/src/domains/workflows/canonical";

/**
 * The one real tenant flow A1 asks for: **send → wait → switch on an audience** (RFC-COMMS-005 §2).
 *
 * It is a *data* artifact, not code: the seeder creates and publishes the definition through the same API an operator
 * uses, so the flow the demo runs is the flow a tenant would author. Every step is the published grammar's own shape —
 * `welcome-series.test.ts` validates the literal with `validateWorkflowDocument`, which is the same gate publish runs.
 *
 * The two branch sends carry `next: "done"` because a linear step otherwise continues to the following step: without it,
 * the `returning` branch would send both messages.
 */
export const WELCOME_SERIES_NAME = "welcome-series";

export const WELCOME_SERIES_DOCUMENT = {
  name: WELCOME_SERIES_NAME,
  description:
    "Welcome a new customer, wait two days, then branch on live membership of the repeat-buyers audience. The comms gate decides every send; a skip is recorded and the run continues.",
  trigger: { event: "workflow.welcome.requested" },
  steps: [
    {
      id: "hello",
      kind: "send",
      params: {
        trigger: NOTIFICATION_TRIGGERS.welcome,
        channel: "email",
        variables: { name: "there", storeName: "Yoga Store" },
      },
    },
    { id: "pause", kind: "wait", params: { days: 2 } },
    {
      id: "member",
      kind: "resolve",
      params: { fact: "repeatBuyer", from: "audience", key: "repeat-buyers" },
    },
    {
      id: "route",
      kind: "switch",
      params: [
        { when: { "repeatBuyer.member": true }, goto: "returning" },
        // Exactly one default, last: the validator refuses anything else (RFC-004 §2).
        { goto: "newcomer" },
      ],
    },
    {
      id: "returning",
      kind: "send",
      next: "done",
      params: {
        trigger: NOTIFICATION_TRIGGERS.welcome,
        channel: "email",
        variables: { name: "friend", storeName: "Yoga Store" },
      },
    },
    {
      id: "newcomer",
      kind: "send",
      next: "done",
      params: {
        trigger: NOTIFICATION_TRIGGERS.welcome,
        channel: "email",
        variables: { name: "there", storeName: "Yoga Store" },
      },
    },
    { id: "done", kind: "end", params: { reason: "welcome series complete" } },
  ],
} as const;

/** One definition row as the seed reads it back — only what idempotency needs. */
export interface SeededWorkflowDefinition {
  id: string;
  name: string;
  version: number;
  status: string;
  document?: unknown;
}

/**
 * The narrow API surface this step needs, injected rather than imported so the seeder stays API-only (`SEED-01`) and the
 * idempotency rule is testable without a server.
 */
export interface WorkflowSeedApi {
  listDefinitions(): Promise<SeededWorkflowDefinition[]>;
  createDefinition(document: unknown): Promise<{ id: string; version: number }>;
  publishDefinition(id: string): Promise<void>;
  log(message: string): void;
}

export interface WorkflowSeedOutcome {
  action: "created" | "published" | "unchanged";
  definitionId: string;
  version: number;
}

/**
 * Are these the same document?
 *
 * **Not `JSON.stringify` equality**: the stored column is `jsonb`, and Postgres returns object keys in its own order (by
 * key length, then bytes), so the stored form is never byte-identical to the literal this file authored. Comparing the raw
 * strings meant every `seed:demo` saw "different content" and minted a new version — the exact opposite of idempotent.
 * `canonicalJson` sorts keys recursively, so the comparison is about the document, not about its serialization.
 */
function sameDocument(left: unknown, right: unknown): boolean {
  return canonicalJson(left) === canonicalJson(right);
}

/**
 * Create (and publish) the demo flow, or publish a draft that already holds it, or leave an identical published version
 * alone. Re-running the platform seed must not mint a new version every time: a v2 with identical content would move the
 * pinned version of every run started afterwards for no reason.
 */
export async function seedWelcomeSeries(api: WorkflowSeedApi): Promise<WorkflowSeedOutcome> {
  const definitions = await api.listDefinitions();
  const ours = definitions
    .filter((entry) => entry.name === WELCOME_SERIES_NAME)
    .sort((a, b) => b.version - a.version);

  const identical = ours.find((entry) => sameDocument(entry.document, WELCOME_SERIES_DOCUMENT));
  if (identical?.status === "published") {
    api.log(`workflow/${WELCOME_SERIES_NAME} v${identical.version} already published — skipping.`);
    return { action: "unchanged", definitionId: identical.id, version: identical.version };
  }
  if (identical) {
    await api.publishDefinition(identical.id);
    api.log(`workflow/${WELCOME_SERIES_NAME} v${identical.version} published.`);
    return { action: "published", definitionId: identical.id, version: identical.version };
  }

  const created = await api.createDefinition(WELCOME_SERIES_DOCUMENT);
  await api.publishDefinition(created.id);
  api.log(`workflow/${WELCOME_SERIES_NAME} v${created.version} created and published.`);
  return { action: "created", definitionId: created.id, version: created.version };
}
