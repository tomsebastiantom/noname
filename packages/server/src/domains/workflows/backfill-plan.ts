import type { MachineDefinition } from "@noname/contracts";
import { fingerprintOf } from "./canonical";
import type { WorkflowDefinitionRow } from "./ports";
import {
  type BackfillPlan,
  type BackfillSource,
  type BackfillTarget,
  type BackfillAction,
  formatBackfillPlan,
  planMachineBackfill,
} from "./translate-backfill";
import type { GuardTranslation } from "./translate";
import { compareTranslation, formatParityReport, type ParityReport } from "./translate-parity";
import { translateMachineDefinition } from "./translate";

/**
 * RFC-WORKFLOW-006 §7 step 2 over a **real read**: the dry-run backfill plan and its gates.
 *
 * `planMachineBackfill` is pure and takes rows; this module is the ~20 lines the RFC said L29 owed: it reads every
 * `machine_definition_versions` row for a tenant (the real table, through `createMachineDefinitionVersionReader`), maps the
 * workflow definitions that already exist onto the plan's target shape, and returns the plan **together with** the three
 * gates the migration order requires:
 *
 * - `refused === []` — no definition the target model cannot express (a refused one would leave that machine half-migrated
 *   with no record beyond the plan);
 * - `collisions === []` — no two source constructs claiming one document name;
 * - **parity green for every source version** — the harness judged the translation it is about to publish, not just that it
 *   produced documents.
 *
 * It writes nothing. `dryRun` is `true` by type in the plan, and this module has no store writer at all: the only calls it
 * makes are `listDefinitionVersions` and `listDefinitions`.
 *
 * **Where the machine-version → workflow-version mapping lives.** The plan *is* the mapping, and it is a projection, not a
 * stored artifact: `PlannedDocument.identity` is `<machine>/v<machineVersion>/<event>` and `PlannedDocument.version` is the
 * workflow version that identity resolves to after the plan runs (`create` → 1, `new-version` → N, `publish`/`reuse` → the
 * stored version). {@link machineVersionMapping} renders exactly that map, so L30 can answer "which workflow definition id
 * serves cart v1" by re-running this plan (it converges: a half-run leaves `publish`, never a second version) instead of
 * persisting a second source of truth beside the documents. A persisted mapping row is the alternative and is **not**
 * taken in this lane: no applied migration is allowed, and a label smuggled into a `strictObject` document is forbidden by
 * RFC-006 §8. Recorded in `docs/2026-12-08/RFC-WORKFLOW-006-MIGRATION.md` §7 step 2 and in the L29 ledger.
 */

/** The read side of the plan: every definition version of a tenant. Structurally `createMachineDefinitionVersionReader`. */
export interface MachineVersionSource {
  listDefinitionVersions(
    orgId: string,
  ): Promise<{ rows: readonly BackfillSource[]; truncated: boolean }>;
}

/** The target side: the workflow definitions that already exist. `createWorkflowPostgresStore` satisfies it. */
export interface WorkflowDefinitionTargetSource {
  listDefinitions(orgId: string): Promise<readonly WorkflowDefinitionRow[]>;
}

export interface BackfillReadDeps {
  sources: MachineVersionSource;
  targets: WorkflowDefinitionTargetSource;
  /** The declared guard equivalences the translation needs (the cart's, from `verticals/commerce`). */
  guards?: readonly GuardTranslation[];
}

/** The parity harness's verdict for one source definition version. */
export interface BackfillParityResult {
  orgId: string;
  machine: string;
  machineVersion: number;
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
 * `ok` is the conjunction: the cutover may proceed only when the plan refuses nothing, collides with nothing, and the
 * parity harness is green for every source version it did translate.
 */
export interface BackfillGates {
  refusedEmpty: boolean;
  collisionsEmpty: boolean;
  parityGreen: boolean;
  ok: boolean;
}

export interface BackfillReadResult {
  plan: BackfillPlan;
  parity: BackfillParityResult[];
  gates: BackfillGates;
  /** Per org: whether the version read hit its bound, so a truncated estate is visible instead of implied. */
  truncatedOrgs: string[];
}

/** Map the workflow rows a store returns onto the plan's target shape: the fingerprint is how a re-run recognises content. */
export function backfillTargets(
  definitions: readonly WorkflowDefinitionRow[],
): BackfillTarget[] {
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
 * Per tenant the plan is computed over that tenant's own rows: document names are namespaced by org in the planner
 * (`planKey`), and a cross-tenant read would be a tenancy bug wearing a migration's clothes.
 */
export async function planBackfillOverStores(
  deps: BackfillReadDeps,
  orgIds: readonly string[],
): Promise<BackfillReadResult> {
  const sources: BackfillSource[] = [];
  const targets: BackfillTarget[] = [];
  const truncatedOrgs: string[] = [];
  for (const orgId of orgIds) {
    const read = await deps.sources.listDefinitionVersions(orgId);
    if (read.truncated) truncatedOrgs.push(orgId);
    sources.push(...read.rows);
    targets.push(...backfillTargets(await deps.targets.listDefinitions(orgId)));
  }

  const plan = planMachineBackfill(sources, targets, deps.guards ? { guards: deps.guards } : {});
  const parity = await parityForSources(sources, deps.guards);

  const gates: BackfillGates = {
    refusedEmpty: plan.refused.length === 0,
    collisionsEmpty: plan.collisions.length === 0,
    // Every source version must have been translated **and** judged; a refusal is already caught by `refusedEmpty`, but
    // `parityGreen` must not be vacuously true over the versions that did translate.
    parityGreen:
      parity.length === sources.length && parity.every((result) => result.translated && result.ok),
    ok: false,
  };
  gates.ok = gates.refusedEmpty && gates.collisionsEmpty && gates.parityGreen;

  return { plan, parity, gates, truncatedOrgs };
}

/** Run the harness for one source version. Exported so a caller can judge a single definition without a plan. */
export async function parityForMachineVersion(
  source: BackfillSource,
  guards?: readonly GuardTranslation[],
): Promise<BackfillParityResult> {
  const base = {
    orgId: source.orgId,
    machine: source.name,
    machineVersion: source.version,
    assertions: 0,
  };
  let translated: ReturnType<typeof translateMachineDefinition>;
  try {
    translated = translateMachineDefinition(source.definition, guards ? { guards } : {});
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
    differences: report.differences.map(
      (difference) => `${difference.code}: ${difference.detail}`,
    ),
    report,
  };
}

async function parityForSources(
  sources: readonly BackfillSource[],
  guards?: readonly GuardTranslation[],
): Promise<BackfillParityResult[]> {
  const results: BackfillParityResult[] = [];
  for (const source of sources) {
    results.push(await parityForMachineVersion(source, guards));
  }
  return results;
}

/**
 * The mapping of record: one entry per planned source construct, keyed by the machine identity the plan uses
 * (`<machine>/v<machineVersion>/<event>`) and carrying the workflow document name, the version the plan would leave in
 * place, and the action that gets it there.
 *
 * This is what L30 reads to answer "which workflow version serves cart v1" — by re-running the plan rather than trusting a
 * stored copy (see the module comment for why no mapping row exists in this lane).
 */
export interface MachineVersionMappingEntry {
  identity: string;
  machine: string;
  machineVersion: number;
  event: string;
  documentName: string;
  workflowVersion: number;
  action: BackfillAction;
}

export function machineVersionMapping(plan: BackfillPlan): MachineVersionMappingEntry[] {
  return plan.documents.map((document) => ({
    identity: document.identity,
    machine: document.machine,
    machineVersion: document.machineVersion,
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
      `parity ${gates.parityGreen ? "green" : "RED"})`,
  ];
  if (result.truncatedOrgs.length > 0) {
    lines.push(
      `WARNING: the definition-version read hit its bound for org(s) ${result.truncatedOrgs.join(", ")}; this plan covers only part of the estate.`,
    );
  }
  lines.push("", formatBackfillPlan(result.plan), "", "Parity:", "");
  for (const row of result.parity) {
    lines.push(
      `- ${row.machine} v${row.machineVersion}: ${
        row.translated ? `${row.ok ? "OK" : "FAILED"} (${row.assertions} assertions)` : "REFUSED"
      }`,
    );
    for (const difference of row.differences) lines.push(`    ${difference}`);
  }
  lines.push("", "Machine version → workflow version (the mapping of record):", "");
  for (const entry of machineVersionMapping(result.plan)) {
    lines.push(
      `- ${entry.identity} → ${entry.documentName} v${entry.workflowVersion} (${entry.action})`,
    );
  }
  if (result.parity.some((row) => !row.ok && row.report)) {
    lines.push("", "Parity reports:", "", formatParityReport(result.parity.flatMap((row) => (row.report ? [row.report] : []))));
  }
  return lines.join("\n");
}

/** Re-exported so a caller that only needs a definition's name/version can state the shape without importing the planner. */
export type { BackfillSource, BackfillTarget, MachineDefinition };
