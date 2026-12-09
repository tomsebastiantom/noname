import type { AggregateTypeDefinition } from "@noname/contracts";
import { fingerprintOf } from "./canonical";
import type { WorkflowDefinitionRow } from "./ports";
import type { GuardTranslation } from "./translate";
import { translateAggregateTypeDefinition } from "./translate";
import {
  type BackfillAction,
  type BackfillPlan,
  type BackfillSource,
  type BackfillTarget,
  formatBackfillPlan,
  planAggregateBackfill,
} from "./translate-backfill";
import { compareTranslation, formatParityReport, type ParityReport } from "./translate-parity";

/**
 * RFC-WORKFLOW-006 §7 step 2 over a **real read**: the dry-run backfill plan and its gates.
 *
 * `planAggregateBackfill` is pure and takes rows; this module is the ~20 lines the RFC said L29 owed: it reads every
 * `aggregate_type_versions` row for a tenant (the real table, through `createAggregateTypeVersionReader`), maps the
 * workflow definitions that already exist onto the plan's target shape, and returns the plan **together with** the three
 * gates the migration order requires:
 *
 * - `refused === []` — no definition the target model cannot express (a refused one would leave that aggregate half-migrated
 *   with no record beyond the plan);
 * - `collisions === []` — no two source constructs claiming one document name;
 * - **parity green for every source version** — the harness judged the translation it is about to publish, not just that it
 *   produced documents.
 *
 * It writes nothing. `dryRun` is `true` by type in the plan, and this module has no store writer at all: the only calls it
 * makes are `listDefinitionVersions` and `listDefinitions`.
 *
 * **Where the aggregate-type-version → workflow-version mapping lives.** The plan *is* the mapping, and it is a projection, not a
 * stored artifact: `PlannedDocument.identity` is `<aggregate>/v<typeVersion>/<event>` and `PlannedDocument.version` is the
 * workflow version that identity resolves to after the plan runs (`create` → 1, `new-version` → N, `publish`/`reuse` → the
 * stored version). {@link aggregate typeVersionMapping} renders exactly that map, so L30 can answer "which workflow definition id
 * serves cart v1" by re-running this plan (it converges: a half-run leaves `publish`, never a second version) instead of
 * persisting a second source of truth beside the documents. A persisted mapping row is the alternative and is **not**
 * taken in this lane: no applied migration is allowed, and a label smuggled into a `strictObject` document is forbidden by
 * RFC-006 §8. Recorded in `docs/2026-12-08/RFC-WORKFLOW-006-MIGRATION.md` §7 step 2 and in the L29 ledger.
 */

/** The read side of the plan: every definition version of a tenant. Structurally `createAggregateTypeVersionReader`. */
export interface AggregateTypeVersionSource {
  listDefinitionVersions(
    orgId: string,
  ): Promise<{ rows: readonly BackfillSource[]; truncated: boolean }>;
}

/** The target side: the workflow definitions that already exist. `createWorkflowPostgresStore` satisfies it. */
export interface WorkflowDefinitionTargetSource {
  listDefinitions(orgId: string): Promise<readonly WorkflowDefinitionRow[]>;
}

export interface BackfillReadDeps {
  sources: AggregateTypeVersionSource;
  targets: WorkflowDefinitionTargetSource;
  /** The declared guard equivalences the translation needs (the cart's, from `verticals/commerce`). */
  guards?: readonly GuardTranslation[];
}

/** The parity harness's verdict for one source definition version. */
export interface BackfillParityResult {
  orgId: string;
  aggregate: string;
  typeVersion: number;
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
export interface BackfillGates {
  refusedEmpty: boolean;
  collisionsEmpty: boolean;
  parityGreen: boolean;
  /** False when any tenant's version read hit its bound: the plan covers part of the estate, so it cannot gate a cutover. */
  estateComplete: boolean;
  ok: boolean;
}

export interface BackfillReadResult {
  plan: BackfillPlan;
  parity: BackfillParityResult[];
  gates: BackfillGates;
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
  definitions: readonly WorkflowDefinitionRow[];
}

/** Map the workflow rows a store returns onto the plan's target shape: the fingerprint is how a re-run recognises content. */
export function backfillTargets(definitions: readonly WorkflowDefinitionRow[]): BackfillTarget[] {
  return definitions.map((definition) => ({
    orgId: definition.orgId,
    name: definition.name,
    version: definition.version,
    fingerprint: fingerprintOf(definition.document),
    published: definition.status === "published",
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
export async function planBackfillOverStores(
  deps: BackfillReadDeps,
  orgIds: readonly string[],
): Promise<BackfillReadResult> {
  const sources: BackfillSource[] = [];
  const targets: BackfillTarget[] = [];
  const definitions: WorkflowDefinitionRow[] = [];
  const truncatedOrgs: string[] = [];
  for (const orgId of orgIds) {
    const read = await deps.sources.listDefinitionVersions(orgId);
    if (read.truncated) truncatedOrgs.push(orgId);
    sources.push(...read.rows);
    const existing = await deps.targets.listDefinitions(orgId);
    targets.push(...backfillTargets(existing));
    definitions.push(...existing);
  }

  const plan = planAggregateBackfill(sources, targets, deps.guards ? { guards: deps.guards } : {});
  const parity = await parityForSources(sources, deps.guards);

  const gates: BackfillGates = {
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

/** Run the harness for one source version. Exported so a caller can judge a single definition without a plan. */
export async function parityForAggregateTypeVersion(
  source: BackfillSource,
  guards?: readonly GuardTranslation[],
): Promise<BackfillParityResult> {
  const base = {
    orgId: source.orgId,
    aggregate: source.name,
    typeVersion: source.version,
    assertions: 0,
  };
  let translated: ReturnType<typeof translateAggregateTypeDefinition>;
  try {
    translated = translateAggregateTypeDefinition(source.definition, guards ? { guards } : {});
  } catch (error) {
    return {
      ...base,
      translated: false,
      ok: false,
      differences: [error instanceof Error ? error.message : String(error)],
    };
  }
  const report = await compareTranslation(source.definition, translated, guards ? { guards } : {});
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
  sources: readonly BackfillSource[],
  guards?: readonly GuardTranslation[],
): Promise<BackfillParityResult[]> {
  const results: BackfillParityResult[] = [];
  for (const source of sources) {
    results.push(await parityForAggregateTypeVersion(source, guards));
  }
  return results;
}

/**
 * The mapping of record: one entry per planned source construct, keyed by **tenant and** the machine identity the plan uses
 * (`<aggregate>/v<typeVersion>/<event>`), carrying the workflow document name, the version the plan would leave in place,
 * and the action that gets it there.
 *
 * `orgId` is part of the entry (round 2, P1-6): the CLI accepts several tenants, and two tenants' carts produce identical
 * `identity` strings — without the org, the mapping is ambiguous exactly where L30 is told to resolve a `definitionId` from
 * it. Rows are keyed by `(orgId, identity)`.
 *
 * This is what L30 reads to answer "which workflow version serves cart v1" — by re-running the plan rather than trusting a
 * stored copy (see the module comment for why no mapping row exists in this lane). It yields **name + version**, not a
 * `definitionId`: resolving an id needs the definition rows (`aggregate-type-version-map.ts` does it, which is why that module
 * exists).
 */
export interface AggregateTypeVersionMappingEntry {
  orgId: string;
  identity: string;
  aggregate: string;
  typeVersion: number;
  event: string;
  documentName: string;
  workflowVersion: number;
  action: BackfillAction;
}

export function aggregateTypeVersionMapping(
  plan: BackfillPlan,
): AggregateTypeVersionMappingEntry[] {
  return plan.documents.map((document) => ({
    orgId: document.orgId,
    identity: document.identity,
    aggregate: document.aggregate,
    typeVersion: document.typeVersion,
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
export function formatBackfillReadResult(result: BackfillReadResult): string {
  const gates = result.gates;
  const lines = [
    `Backfill dry run — gates: ${gates.ok ? "OK" : "NOT OK"} ` +
      `(refused ${gates.refusedEmpty ? "none" : "PRESENT"}, ` +
      `collisions ${gates.collisionsEmpty ? "none" : "PRESENT"}, ` +
      `parity ${gates.parityGreen ? "green" : "RED"}, ` +
      `estate ${gates.estateComplete ? "complete" : "TRUNCATED"})`,
  ];
  if (result.truncatedOrgs.length > 0) {
    // The gate is `estateComplete`; this line says which tenants made it fail and how to fix it.
    lines.push(
      `ESTATE INCOMPLETE: the definition-version read hit its bound for org(s) ${result.truncatedOrgs.join(", ")}; this plan covers part of the estate and cannot gate a cutover. Raise AGGREGATE_TYPE_VERSION_READ_LIMIT (or run the plan per range) and re-run.`,
    );
  }
  lines.push("", formatBackfillPlan(result.plan), "", "Parity:", "");
  for (const row of result.parity) {
    lines.push(
      `- ${row.aggregate} v${row.typeVersion}: ${
        row.translated ? `${row.ok ? "OK" : "FAILED"} (${row.assertions} assertions)` : "REFUSED"
      }`,
    );
    for (const difference of row.differences) lines.push(`    ${difference}`);
  }
  lines.push("", "Aggregate version → workflow version (the mapping of record):", "");
  for (const entry of aggregateTypeVersionMapping(result.plan)) {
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
export type { AggregateTypeDefinition, BackfillSource, BackfillTarget };
