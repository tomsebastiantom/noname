import type { StateMachineDefinition } from "@noname/contracts";
import { fingerprintOf } from "./canonical";
import type { GuardTranslation } from "./compile";
import { compileStateMachineDefinition } from "./compile";
import { compareCompilation, formatParityReport, type ParityReport } from "./compile-parity";
import {
  buildCompilationPlan,
  type CompilationAction,
  type CompilationPlan,
  type CompilationSource,
  type CompilationTarget,
  formatCompilationPlan,
} from "./compile-plan-build";
import type { WorkflowDocumentRow } from "./ports";

/**
 * RFC-WORKFLOW-006 §7 step 2 over a **real read**: the dry-run backfill plan and its gates.
 *
 * `buildCompilationPlan` is pure and takes rows; this module is the ~20 lines the RFC said L29 owed: it reads every
 * `state_machine_versions` row for a tenant (the real table, through `createStateMachineVersionReader`), maps the
 * workflow definitions that already exist onto the plan's target shape, and returns the plan **together with** the three
 * gates the migration order requires:
 *
 * - `refused === []` — no definition the target model cannot express (a refused one would leave that state machine half-migrated
 *   with no record beyond the plan);
 * - `collisions === []` — no two source constructs claiming one document name;
 * - **parity green for every source version** — the harness judged the translation it is about to publish, not just that it
 *   produced documents.
 *
 * It writes nothing. `dryRun` is `true` by type in the plan, and this module has no store writer at all: the only calls it
 * makes are `listStateMachineVersions` and `listDocuments`.
 *
 * **Where the state machine version → workflow document version mapping lives.** The plan *is* the mapping, and it is a projection, not a
 * stored artifact: `PlannedDocument.identity` is `<state machine>/v<version>/<event>` and `PlannedDocument.version` is the
 * workflow version that identity resolves to after the plan runs (`create` → 1, `new-version` → N, `publish`/`reuse` → the
 * stored version). {@link stateMachineVersionMapping} renders exactly that map, so L30 can answer "which workflow definition id
 * serves cart v1" by re-running this plan (it converges: a half-run leaves `publish`, never a second version) instead of
 * persisting a second source of truth beside the documents. A persisted mapping row is the alternative and is **not**
 * taken in this lane: no applied migration is allowed, and a label smuggled into a `strictObject` document is forbidden by
 * RFC-006 §8. Recorded in `docs/2026-12-08/RFC-WORKFLOW-006-MIGRATION.md` §7 step 2 and in the L29 ledger.
 */

/** The read side of the plan: every definition version of a tenant. Structurally `createStateMachineVersionReader`. */
export interface StateMachineVersionSource {
  listStateMachineVersions(
    orgId: string,
  ): Promise<{ rows: readonly CompilationSource[]; truncated: boolean }>;
}

/** The target side: the workflow definitions that already exist. `createWorkflowPostgresStore` satisfies it. */
export interface WorkflowDocumentTargetSource {
  listDocuments(orgId: string): Promise<readonly WorkflowDocumentRow[]>;
}

export interface CompilationPlanDeps {
  sources: StateMachineVersionSource;
  targets: WorkflowDocumentTargetSource;
  /** The declared guard equivalences the translation needs (the cart's, from `verticals/commerce`). */
  guards?: readonly GuardTranslation[];
}

/** The parity harness's verdict for one source definition version. */
export interface CompilationParityResult {
  orgId: string;
  stateMachine: string;
  stateMachineVersion: number;
  /** False when the definition was refused by the translator — there is nothing to judge, and the `refused` gate fails. */
  translated: boolean;
  ok: boolean;
  assertions: number;
  differences: string[];
  report?: ParityReport;
}

/**
 * The gates RFC-006 §7 step 2 states, as values rather than a sentence an operator has to trust.
 *
 * `ok` is the conjunction: the cutover may proceed only when the plan refuses nothing, collides with nothing, the parity
 * harness is green for every source version it did translate, **and the read covered the whole estate**.
 *
 * `estateComplete` is a gate and not a warning (round 2, P1-2): the version read is bounded, so a tenant with more versions
 * than the bound produced a plan over *part* of its runtime. A warning beside `GATES OK` is a green light over a partial
 * estate — the exact failure mode the gates exist to prevent — so truncation fails `ok` and the exit code.
 */
export interface CompilationGates {
  refusedEmpty: boolean;
  collisionsEmpty: boolean;
  parityGreen: boolean;
  /** False when any tenant's version read hit its bound: the plan covers part of the estate, so it cannot gate a cutover. */
  estateComplete: boolean;
  ok: boolean;
}

export interface CompilationPlanResult {
  plan: CompilationPlan;
  parity: CompilationParityResult[];
  gates: CompilationGates;
  /** Per org: whether the version read hit its bound. A gate (`estateComplete`), not a note. */
  truncatedOrgs: string[];
  /**
   * The workflow definition rows the plan was computed against — read once, for the plan.
   *
   * They are carried out of here because the **apply** path (L30) needs them: the plan says `publish v1` of a document name,
   * and only the row knows that version's `definitionId`, which `WorkflowService.publish` requires. Re-reading them in the
   * writer would let the plan and the write disagree about what exists, and the whole point of the converging plan is that
   * the two agree.
   */
  definitions: readonly WorkflowDocumentRow[];
}

/** Map the workflow rows a store returns onto the plan's target shape: the fingerprint is how a re-run recognises content. */
export function compilationTargets(
  definitions: readonly WorkflowDocumentRow[],
): CompilationTarget[] {
  return definitions.map((definition) => ({
    orgId: definition.orgId,
    workflowId: definition.workflowId,
    version: definition.version,
    fingerprint: fingerprintOf(definition.document),
    published: definition.status === "published",
    draft: definition.status === "draft",
    source: definition.source,
  }));
}

/**
 * Read, plan, and judge — the whole dry run over real stores.
 *
 * Tenancy comes from **keying plus one read per tenant**, not from structure: the planner keys every decision by
 * `(orgId, documentName)` (`planKey`), and this function calls the reader once per org instead of filtering one
 * cross-tenant read. So "two tenants' carts are two plans" is true because each row carries its org and each read is
 * scoped — not because the shape prevents a mixed input. A caller that handed rows from two tenants' readers would get a
 * plan whose entries still carry the right org, but whose *reads* were not isolated; that is why the org list is a
 * parameter here rather than something derived from the rows.
 */
export async function planCompilation(
  deps: CompilationPlanDeps,
  orgIds: readonly string[],
): Promise<CompilationPlanResult> {
  const sources: CompilationSource[] = [];
  const targets: CompilationTarget[] = [];
  const definitions: WorkflowDocumentRow[] = [];
  const truncatedOrgs: string[] = [];
  for (const orgId of orgIds) {
    const read = await deps.sources.listStateMachineVersions(orgId);
    if (read.truncated) truncatedOrgs.push(orgId);
    sources.push(...read.rows);
    const existing = await deps.targets.listDocuments(orgId);
    targets.push(...compilationTargets(existing));
    definitions.push(...existing);
  }

  const plan = buildCompilationPlan(sources, targets, deps.guards ? { guards: deps.guards } : {});
  const parity = await parityForSources(sources, deps.guards);

  const gates: CompilationGates = {
    refusedEmpty: plan.refused.length === 0,
    collisionsEmpty: plan.collisions.length === 0,
    // Every source version must have been translated **and** judged; a refusal is already caught by `refusedEmpty`, but
    // `parityGreen` must not be vacuously true over the versions that did translate.
    parityGreen:
      parity.length === sources.length && parity.every((result) => result.translated && result.ok),
    estateComplete: truncatedOrgs.length === 0,
    ok: false,
  };
  gates.ok =
    gates.refusedEmpty && gates.collisionsEmpty && gates.parityGreen && gates.estateComplete;

  return { plan, parity, gates, truncatedOrgs, definitions };
}

/**
 * The **version-scoped** form of the plan: compile exactly one state machine version (RFC-WORKFLOW-008 §4 D2).
 *
 * Publish must compile the version the caller named, not plan the tenant: `planCompilation` reads every version of every
 * machine, and applying that from a publish would author other machines' documents and other versions' documents as a
 * side effect. So this function takes the source the publish action loaded, reads the tenant's existing workflow documents
 * (the plan's targets), and judges the same four gates over that single source.
 *
 * The gates are the same values, not a second implementation: `gateRefusal` is what the publish route checks, so a
 * refused definition, a collision or a parity failure aborts before anything is written. It writes nothing here either —
 * the only calls are `listDocuments` and the pure planner/harness.
 */
export interface VersionCompilationDeps {
  /** The workflow documents that already exist for the source's tenant. `createWorkflowPostgresStore` satisfies it. */
  targets: WorkflowDocumentTargetSource;
  guards?: readonly GuardTranslation[];
}

export async function planVersionCompilation(
  deps: VersionCompilationDeps,
  source: CompilationSource,
): Promise<CompilationPlanResult> {
  const existing = await deps.targets.listDocuments(source.orgId);
  const plan = buildCompilationPlan(
    [source],
    compilationTargets(existing),
    deps.guards ? { guards: deps.guards } : {},
  );
  const parity = [await parityForStateMachineVersion(source, deps.guards)];

  const gates: CompilationGates = {
    refusedEmpty: plan.refused.length === 0,
    collisionsEmpty: plan.collisions.length === 0,
    // One source, one verdict: this is not vacuously true, it names exactly the version being published.
    parityGreen: parity.every((result) => result.translated && result.ok),
    // A version-scoped read cannot truncate: it reads one row and the tenant's documents.
    estateComplete: true,
    ok: false,
  };
  gates.ok =
    gates.refusedEmpty && gates.collisionsEmpty && gates.parityGreen && gates.estateComplete;

  return { plan, parity, gates, truncatedOrgs: [], definitions: existing };
}

/** Run the harness for one source version. Exported so a caller can judge a single definition without a plan. */
export async function parityForStateMachineVersion(
  source: CompilationSource,
  guards?: readonly GuardTranslation[],
): Promise<CompilationParityResult> {
  const base = {
    orgId: source.orgId,
    stateMachine: source.name,
    stateMachineVersion: source.version,
    assertions: 0,
  };
  let translated: ReturnType<typeof compileStateMachineDefinition>;
  try {
    translated = compileStateMachineDefinition(source.definition, guards ? { guards } : {});
  } catch (error) {
    return {
      ...base,
      translated: false,
      ok: false,
      differences: [error instanceof Error ? error.message : String(error)],
    };
  }
  const report = await compareCompilation(source.definition, translated, guards ? { guards } : {});
  return {
    ...base,
    translated: true,
    ok: report.ok,
    assertions: report.assertions,
    differences: report.differences.map((difference) => `${difference.code}: ${difference.detail}`),
    report,
  };
}

async function parityForSources(
  sources: readonly CompilationSource[],
  guards?: readonly GuardTranslation[],
): Promise<CompilationParityResult[]> {
  const results: CompilationParityResult[] = [];
  for (const source of sources) {
    results.push(await parityForStateMachineVersion(source, guards));
  }
  return results;
}

/**
 * The mapping of record: one entry per planned source construct, keyed by **tenant and** the machine identity the plan uses
 * (`<state machine>/v<version>/<event>`), carrying the workflow document name, the version the plan would leave in place,
 * and the action that gets it there.
 *
 * `orgId` is part of the entry (round 2, P1-6): the CLI accepts several tenants, and two tenants' carts produce identical
 * `identity` strings — without the org, the mapping is ambiguous exactly where L30 is told to resolve a `definitionId` from
 * it. Rows are keyed by `(orgId, identity)`.
 *
 * This is what L30 reads to answer "which workflow version serves cart v1" — by re-running the plan rather than trusting a
 * stored copy (see the module comment for why no mapping row exists in this lane). It yields **name + version**, not a
 * `definitionId`: resolving an id needs the definition rows (`state-machine-version-map.ts` does it, which is why that module
 * exists).
 */
export interface StateMachineVersionMappingEntry {
  orgId: string;
  /** The stable workflow identity this event belongs to (same across machine versions). */
  workflowId: string | null;
  identity: string;
  stateMachine: string;
  stateMachineVersion: number;
  event: string;
  documentName: string;
  workflowVersion: number;
  action: CompilationAction;
}

export function stateMachineVersionMapping(
  plan: CompilationPlan,
): StateMachineVersionMappingEntry[] {
  return plan.documents.map((document) => ({
    orgId: document.orgId,
    workflowId: document.workflowId,
    identity: document.identity,
    stateMachine: document.stateMachine,
    stateMachineVersion: document.stateMachineVersion,
    event: document.event,
    documentName: document.documentName,
    workflowVersion: document.version,
    action: document.action,
  }));
}

/**
 * The dry run as the text an operator reads: the plan, the gates, the mapping, then anything refused or collided.
 *
 * The gates come first and say what they are (`ok`/`not ok`) because a plan whose text starts with 30 rows and ends with
 * "1 refused" is a plan a tired reader approves.
 */
export function formatCompilationPlanResult(result: CompilationPlanResult): string {
  const gates = result.gates;
  const lines = [
    `Compilation dry run — gates: ${gates.ok ? "OK" : "NOT OK"} ` +
      `(refused ${gates.refusedEmpty ? "none" : "PRESENT"}, ` +
      `collisions ${gates.collisionsEmpty ? "none" : "PRESENT"}, ` +
      `parity ${gates.parityGreen ? "green" : "RED"}, ` +
      `estate ${gates.estateComplete ? "complete" : "TRUNCATED"})`,
  ];
  if (result.truncatedOrgs.length > 0) {
    // The gate is `estateComplete`; this line says which tenants made it fail and how to fix it.
    lines.push(
      `ESTATE INCOMPLETE: the definition-version read hit its bound for org(s) ${result.truncatedOrgs.join(", ")}; this plan covers part of the estate and cannot gate a cutover. Raise STATE_MACHINE_VERSION_READ_LIMIT (or run the plan per range) and re-run.`,
    );
  }
  lines.push("", formatCompilationPlan(result.plan), "", "Parity:", "");
  for (const row of result.parity) {
    lines.push(
      `- ${row.stateMachine} v${row.stateMachineVersion}: ${
        row.translated ? `${row.ok ? "OK" : "FAILED"} (${row.assertions} assertions)` : "REFUSED"
      }`,
    );
    for (const difference of row.differences) lines.push(`    ${difference}`);
  }
  lines.push("", "State machine version → workflow document version (the mapping of record):", "");
  for (const entry of stateMachineVersionMapping(result.plan)) {
    // The tenant is printed with the identity: two tenants' carts share an identity, never a row.
    lines.push(
      `- [${entry.orgId}] ${entry.identity} → ${entry.documentName} v${entry.workflowVersion} (${entry.action})`,
    );
  }
  if (result.parity.some((row) => !row.ok && row.report)) {
    lines.push(
      "",
      "Parity reports:",
      "",
      formatParityReport(result.parity.flatMap((row) => (row.report ? [row.report] : []))),
    );
  }
  return lines.join("\n");
}

/** Re-exported so a caller that only needs a definition's name/version can state the shape without importing the planner. */
export type { CompilationSource, CompilationTarget, StateMachineDefinition };
