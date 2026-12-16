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

/** One workflow item as the seed reads it back, with its versions, newest first. */
export interface SeededWorkflowVersion {
  id: string;
  version: number;
  status: string;
  document: unknown;
  name: string;
}

export interface SeededWorkflowDocument {
  id: string;
  name: string;
  /** The seeder's own marker; `null` on an operator-authored workflow (identity Option A: never match the label). */
  seedKey?: string | null;
  versions: SeededWorkflowVersion[];
}

/** The narrow API surface this step needs, injected rather than imported so the seeder stays API-only (SEED-01). */
export interface WorkflowSeedApi {
  listWorkflows(): Promise<SeededWorkflowDocument[]>;
  createWorkflow(document: unknown, seedKey?: string): Promise<SeededWorkflowDocument>;
  saveDraft(workflowId: string, document: unknown): Promise<SeededWorkflowDocument>;
  publishWorkflow(workflowId: string): Promise<SeededWorkflowDocument>;
  log(message: string): void;
}

export interface WorkflowSeedOutcome {
  action: "created" | "published" | "unchanged";
  workflowId: string;
  version: number;
}

/**
 * Are these the same document?
 *
 * **Not JSON.stringify equality**: the stored column is jsonb and returns object keys in its own order. canonicalJson
 * sorts keys recursively, so the comparison is about the document, not its serialization.
 */
function sameDocument(left: unknown, right: unknown): boolean {
  return canonicalJson(left) === canonicalJson(right);
}

function draftOf(workflow: SeededWorkflowDocument): SeededWorkflowVersion | undefined {
  return workflow.versions.find((version) => version.status === "draft");
}

/**
 * Create (and publish) the demo flow through the workflow-id API. Identity Option A: a workflow is a stable item with
 * a working draft (S1). Re-running the seed saves the same draft in place, publishes a stale draft, or leaves an
 * identical published version alone — it never emits a new version with identical content.
 */
export async function seedWelcomeSeries(api: WorkflowSeedApi): Promise<WorkflowSeedOutcome> {
  const workflows = await api.listWorkflows();
  // Identity is never the display label: a user may own a workflow called "welcome-series". Only a workflow this seed
  // created (its stable seedKey) is found again; otherwise a fresh workflow is created, even if the label is taken.
  const ours = workflows.find((workflow) => workflow.seedKey === WELCOME_SERIES_NAME);
  if (!ours) {
    const created = await api.createWorkflow(WELCOME_SERIES_DOCUMENT, WELCOME_SERIES_NAME);
    const published = await api.publishWorkflow(created.id);
    const live = published.versions.find((version) => version.status === "published");
    api.log(`workflow/${WELCOME_SERIES_NAME} v${live?.version ?? 1} created and published.`);
    return { action: "created", workflowId: created.id, version: live?.version ?? 1 };
  }

  const live = ours.versions
    .filter((version) => version.status === "published")
    .sort((a, b) => b.version - a.version)[0];
  if (live && sameDocument(live.document, WELCOME_SERIES_DOCUMENT)) {
    api.log(`workflow/${WELCOME_SERIES_NAME} v${live.version} already published — skipping.`);
    return { action: "unchanged", workflowId: ours.id, version: live.version };
  }
  const draft = draftOf(ours);
  const saved =
    draft && sameDocument(draft.document, WELCOME_SERIES_DOCUMENT)
      ? ours
      : await api.saveDraft(ours.id, WELCOME_SERIES_DOCUMENT);
  const published = await api.publishWorkflow(saved.id);
  const nowLive = published.versions
    .filter((version) => version.status === "published")
    .sort((a, b) => b.version - a.version)[0];
  api.log(`workflow/${WELCOME_SERIES_NAME} v${nowLive?.version ?? 0} published.`);
  return { action: "published", workflowId: ours.id, version: nowLive?.version ?? 0 };
}
