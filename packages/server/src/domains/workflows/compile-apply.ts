import type { CompilationPlanResult } from "./compile-plan";
import type { CompilationAction, CompilationPlan, PlannedDocument } from "./compile-plan-build";
import { mayPerform, WORKFLOW_LIFECYCLE_CODES, type WorkflowActor } from "./lifecycle";
import { sameSource, type WorkflowDocumentRow } from "./ports";
import type { WorkflowOperation, WorkflowService } from "./service";

/**
 * RFC-WORKFLOW-006 §7 step 3 — **publish the documents**, through the normal definition service, under a named operator.
 *
 * The dry run (step 2) answers "what would this publish?"; this module is the only thing in the repo that answers "publish
 * it" — and it is careful about the three properties the migration order depends on.
 *
 * 1. **It goes through RFC-005's lifecycle, not around it.** Every document is `createDraft` then `publish` (or just
 *    `publish` for a version the plan says already carries the right content). Publishing stays **human-only** — the
 *    lifecycle table lists `human` for `publish`/`retire` (authorship admits `human`/`agent`), and the engine's kind
 *    cannot reach it — so the caller must pass a named human operator, and this module refuses before writing anything
 *    when it is not one. There is no bypass flag and no "system" actor: a migration that could publish without a person
 *    would be the governance hole RFC-005 exists to close.
 * 2. **It refuses on any gate failure, before writing.** `refused`, `collisions`, `parity` and `estateComplete` are gates
 *    (L29 made the last two real). An apply over a plan with a refused definition or a truncated read would publish part of
 *    an estate and leave the rest silently un-migrated, which is precisely the failure the gates were added for.
 * 3. **It converges.** The plan is the running ledger: `create`/`new-version` → author then publish, `publish` → publish
 *    the stored version (the crash window between author and publish), `reuse` → nothing. So a run that dies halfway, or a
 *    second run of the same command, re-plans to `publish`/`reuse` and finishes the job instead of authoring duplicates.
 *    The CLI then re-plans and requires the converged answer (`reuse` for every document, same identity→version mapping) —
 *    the gate RFC §7 step 3 states, as a value.
 */

/** What an apply did to one document. `unchanged` is a verdict, not an omission: a re-run is mostly this. */
export type CompilationApplyAction = CompilationAction | "unchanged";

export interface CompiledDocument {
  orgId: string;
  /** The stable workflow item (one per state-machine event). */
  workflowId: string | null;
  identity: string;
  documentName: string;
  /** The workflow version the document ended at. */
  version: number;
  action: CompilationApplyAction;
  /** The `workflow_documents.id` the document ended at, when the plan's version existed or was created. */
  documentId: string | null;
}

export type CompilationApplyResult =
  | {
      ok: true;
      applied: CompiledDocument[];
      counts: { authored: number; published: number; unchanged: number };
    }
  | {
      ok: false;
      /** Why the apply stopped or never started — one sentence an operator can act on. */
      reason: string;
      /** What was written before it stopped (empty when a gate refused it up front). */
      applied: CompiledDocument[];
      counts: { authored: number; published: number; unchanged: number };
    };

export interface CompilationApplyDeps {
  /** The read + plan the operator just reviewed. An apply is always **after** a dry run, never instead of one. */
  result: CompilationPlanResult;
  /** The definition service — the same one the HTTP surface calls (RFC-005's lifecycle, not a writer beside it). */
  service: Pick<WorkflowService, "publish" | "createGeneratedWorkflow" | "saveGeneratedDraft">;
  /** The named human operator. `publish` stays human-only; this is refused, not coerced, for any other kind. */
  actor: WorkflowActor;
  log?: (line: string) => void;
}

/** The gates as the refusal text, or `null` when every one passed. */
export function gateRefusal(result: CompilationPlanResult): string | null {
  const gates = result.gates;
  if (gates.ok) return null;
  const failed: string[] = [];
  if (!gates.refusedEmpty) failed.push(`refused ${result.plan.refused.length}`);
  if (!gates.collisionsEmpty) failed.push(`collisions ${result.plan.collisions.length}`);
  if (!gates.parityGreen) failed.push("parity RED");
  if (!gates.estateComplete) failed.push(`estate TRUNCATED (${result.truncatedOrgs.join(", ")})`);
  return `refusing to publish: the plan's gates failed (${failed.join(", ")})`;
}

export async function applyCompilation(
  deps: CompilationApplyDeps,
): Promise<CompilationApplyResult> {
  const log = deps.log ?? (() => undefined);
  const applied: CompiledDocument[] = [];
  const counts = { authored: 0, published: 0, unchanged: 0 };

  // The actor gate comes first: an actor that may not publish learns nothing about the plan (the service's own order).
  if (!mayPerform("author", deps.actor) || !mayPerform("publish", deps.actor)) {
    return {
      ok: false,
      reason:
        `publishing documents is a human act (RFC-005 §D5): actor ${deps.actor.kind}:${deps.actor.id} ` +
        "may not author or publish a workflow version",
      applied,
      counts,
    };
  }

  const gate = gateRefusal(deps.result);
  if (gate) return { ok: false, reason: gate, applied, counts };
  if (deps.result.plan.documents.length === 0) {
    return {
      ok: false,
      reason: "the plan contains no documents to publish (is the aggregate estate empty?)",
      applied,
      counts,
    };
  }

  const byIdentity = new Map<string, WorkflowDocumentRow>();
  for (const definition of deps.result.definitions) {
    byIdentity.set(
      `${definition.orgId}\u0000${definition.workflowId}\u0000${definition.version}`,
      definition,
    );
  }
  // A workflow the apply just created: another machine version of the same event targets the same workflow.
  const workflowByOrigin = new Map<string, string>();

  for (const document of deps.result.plan.documents) {
    const step = await applyOne(document, deps, byIdentity, workflowByOrigin, counts);
    if (!step.ok) {
      return { ok: false, reason: step.reason, applied, counts };
    }
    if (step.value) applied.push(step.value);
    log(describeApplied(document, step.value));
  }

  return { ok: true, applied, counts };
}

async function applyOne(
  document: PlannedDocument,
  deps: CompilationApplyDeps,
  byIdentity: Map<string, WorkflowDocumentRow>,
  workflowByOrigin: Map<string, string>,
  counts: { authored: number; published: number; unchanged: number },
): Promise<{ ok: true; value: CompiledDocument | null } | { ok: false; reason: string }> {
  // A workflow this apply already created for the same state-machine event (an earlier machine version in the
  // same plan): identity Option A says every machine version of an event is a version of the one workflow, not a new
  // workflow item. The plan cannot know the id of a workflow that does not exist yet, so the apply remembers it.
  const originKey = `${document.orgId}\u0000${document.stateMachine}\u0000${document.event}`;
  const workflowId = document.workflowId ?? workflowByOrigin.get(originKey) ?? null;
  const base = {
    orgId: document.orgId,
    workflowId,
    identity: document.identity,
    documentName: document.documentName,
    version: document.version,
  };

  if (document.action === "reuse") {
    // Nothing to write: a published version already carries this exact document. Counted so a re-run reads as "converged",
    // not as "did nothing".
    const existing = byIdentity.get(
      `${document.orgId}\u0000${document.workflowId ?? ""}\u0000${document.version}`,
    );
    if (!existing || !carriesSource(existing, document)) {
      return {
        ok: false,
        reason: `the plan says to reuse ${document.documentName} v${document.version} (${document.identity}), but the stored version does not carry that source; re-run the plan`,
      };
    }
    counts.unchanged += 1;
    return {
      ok: true,
      value: { ...base, action: "unchanged", documentId: existing.id },
    };
  }

  if (document.action === "publish") {
    // The crash window: the content is already stored at this version, only its lifecycle is missing. Publishing it is the
    // converging move — authoring a new version would mint v(next) for content already at v(n) on every re-run.
    const existing = byIdentity.get(
      `${document.orgId}\u0000${document.workflowId ?? ""}\u0000${document.version}`,
    );
    if (!existing) {
      return {
        ok: false,
        reason: `the plan says to publish ${document.documentName} v${document.version} (${document.identity}), but that version is not stored; re-run the plan`,
      };
    }
    // A stored draft being published must actually be this compiled document. Without this check a hand-authored
    // version that happens to have the same name and content would be adopted into the compiled family by
    // publishing it (DECISION-WORKFLOW-AUTHORING-UX D2: one origin per name).
    if (!carriesSource(existing, document)) {
      return {
        ok: false,
        reason: `the stored ${document.documentName} v${document.version} does not carry the source of ${document.identity}; it is not a compiled document of that family`,
      };
    }
    const published = await deps.service.publish(document.orgId, deps.actor, existing.id, {
      source: {
        stateMachine: document.stateMachine,
        stateMachineVersion: document.stateMachineVersion,
        event: document.event,
      },
    });
    if (!published.ok) return { ok: false, reason: publishRefusal(published, document) };
    counts.published += 1;
    // The row is not read back: `publish` answers the published version, so the id is the one we just published.
    return {
      ok: true,
      value: { ...base, action: "publish", documentId: published.value.id },
    };
  }

  // `create` / `new-version`: author the document, then publish it. Two writes, deliberately (RFC-005 §D2): a version is
  // authored as a draft and publishing freezes it, which is what makes the crash window above a case the plan must handle.
  if (!document.document) {
    return {
      ok: false,
      reason: `the plan says to author ${document.documentName} v${document.version} (${document.identity}) but carries no document; the plan is inconsistent`,
    };
  }
  const source = {
    stateMachine: document.stateMachine,
    stateMachineVersion: document.stateMachineVersion,
    event: document.event,
  };
  // One workflow per state-machine event, across machine versions (identity Option A). A machine version is
  // provenance on the version row, never a new workflow item. `workflowId` above is the planned owner or the one this
  // apply just created for an earlier machine version of the same event.
  if (!workflowId) {
    const created = await deps.service.createGeneratedWorkflow(
      document.orgId,
      deps.actor,
      document.document,
      source,
    );
    if (!created.ok) {
      return {
        ok: false,
        reason: `authoring ${document.documentName} v${document.version} failed (${created.status}): ${created.error}`,
      };
    }
    workflowByOrigin.set(originKey, created.value.id);
    const draft = created.value.versions.find((version) => version.status === "draft");
    if (!draft) {
      return { ok: false, reason: "authoring a generated workflow produced no working draft" };
    }
    counts.authored += 1;
    const firstPublished = await deps.service.publish(document.orgId, deps.actor, draft.id, {
      source,
    });
    if (!firstPublished.ok) return { ok: false, reason: publishRefusal(firstPublished, document) };
    counts.published += 1;
    return {
      ok: true,
      value: {
        ...base,
        workflowId: created.value.id,
        action: document.action,
        documentId: firstPublished.value.id,
      },
    };
  }

  // S1: the generated edit is the workflow's one working draft, updated in place (or a new draft at max(version)+1
  // when the workflow is live and has no draft). Publishing then freezes exactly that row.
  const saved = await deps.service.saveGeneratedDraft(
    document.orgId,
    deps.actor,
    workflowId,
    document.document,
    source,
  );
  if (!saved.ok) {
    return {
      ok: false,
      reason: `authoring ${document.documentName} v${document.version} failed (${saved.status}): ${saved.error}`,
    };
  }
  const draft = saved.value.versions.find((version) => version.status === "draft");
  if (!draft) {
    return { ok: false, reason: "saving a generated draft produced no working draft" };
  }
  if (draft.version !== document.version) {
    return {
      ok: false,
      reason:
        `authoring ${document.documentName} v${document.version} produced v${draft.version}; ` +
        "something else wrote between the plan and the apply — re-run the plan",
    };
  }
  counts.authored += 1;

  const published = await deps.service.publish(document.orgId, deps.actor, draft.id, {
    source: {
      stateMachine: document.stateMachine,
      stateMachineVersion: document.stateMachineVersion,
      event: document.event,
    },
  });
  if (!published.ok) return { ok: false, reason: publishRefusal(published, document) };
  counts.published += 1;
  return {
    ok: true,
    value: { ...base, action: document.action, documentId: published.value.id },
  };
}

/** Whether a stored row carries exactly the compiler provenance this planned document claims. */
function carriesSource(existing: WorkflowDocumentRow, document: PlannedDocument): boolean {
  return sameSource(existing.source, {
    stateMachine: document.stateMachine,
    stateMachineVersion: document.stateMachineVersion,
    event: document.event,
  });
}

function publishRefusal(
  published: Extract<WorkflowOperation<WorkflowDocumentRow>, { ok: false }>,
  document: PlannedDocument,
): string {
  // An "already published" refusal is the one case that is not a failure of the apply: another writer (or a re-run that
  // raced) got there first, and the plan re-run will say `reuse`. It is still reported — a silent success would hide that
  // two operators are publishing at once.
  if (published.code === WORKFLOW_LIFECYCLE_CODES.alreadyPublished) {
    return `publishing ${document.documentName} v${document.version} failed: it was published concurrently; re-run the plan to confirm convergence`;
  }
  return `publishing ${document.documentName} v${document.version} failed (${published.status}): ${published.error}`;
}

function describeApplied(document: PlannedDocument, value: CompiledDocument | null): string {
  if (!value) return `- ${document.identity} → ${document.documentName} v${document.version}`;
  return `- [${document.orgId}] ${document.identity} → ${document.documentName} v${document.version}: ${verbOf(value.action)}`;
}

/** The verb, spelled once, so the streaming log and the summary cannot describe the same write differently. */
function verbOf(action: CompilationApplyAction): string {
  if (action === "unchanged") return "unchanged (already published)";
  if (action === "publish") return "published the stored version";
  return "authored and published";
}

/** The apply as the text an operator reads: what changed, what did not, and the totals. */
export function formatCompilationApply(
  result: CompilationApplyResult,
  plan: CompilationPlan,
): string {
  const lines = [
    result.ok
      ? `Compilation apply — PUBLISHED (authored ${result.counts.authored} · published ${result.counts.published} · unchanged ${result.counts.unchanged})`
      : `Compilation apply — REFUSED: ${result.reason}`,
  ];
  if (result.applied.length > 0) {
    lines.push("", "Changed:", "");
    for (const document of result.applied) {
      lines.push(
        `- [${document.orgId}] ${document.identity} → ${document.documentName} v${document.version}: ${verbOf(document.action)}`,
      );
    }
  }
  if (result.ok) {
    lines.push(
      "",
      `Planned documents: ${plan.documents.length} (the re-plan below must show every one as \`reuse\`).`,
    );
  }
  return lines.join("\n");
}

/**
 * The convergence verdict: re-run the plan after the apply and require **every** document to say `reuse` at the same
 * version the first plan left in place.
 *
 * This is RFC §7 step 3's gate ("the plan's identity→version mapping is unchanged by the publish (re-run the plan:
 * `reuse`)") expressed as a function, so the CLI, its tests and the L31 handoff cannot disagree about what "converged"
 * means. A document that re-plans as `new-version` means the store holds different content under the same name — an apply
 * that published the wrong thing — and is a failure, never a warning.
 */
export function convergenceVerdict(
  before: CompilationPlan,
  after: CompilationPlan,
): { converged: boolean; problems: string[] } {
  const problems: string[] = [];
  const beforeByIdentity = new Map(before.documents.map((entry) => [entry.identity, entry]));
  for (const document of after.documents) {
    if (document.action !== "reuse") {
      problems.push(`${document.identity} re-planned as \`${document.action}\`, not \`reuse\``);
    }
    const planned = beforeByIdentity.get(document.identity);
    if (!planned) {
      problems.push(`${document.identity} appears in the re-plan but not in the plan`);
      continue;
    }
    if (planned.documentName !== document.documentName || planned.version !== document.version) {
      problems.push(
        `${document.identity} resolved to ${document.documentName} v${document.version}, but the plan left ` +
          `${planned.documentName} v${planned.version}`,
      );
    }
  }
  if (after.documents.length !== before.documents.length) {
    problems.push(
      `the re-plan covers ${after.documents.length} documents, the plan ${before.documents.length}`,
    );
  }
  return { converged: problems.length === 0, problems };
}
