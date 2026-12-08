import type { MachineDefinition } from "@noname/contracts";
import { fingerprintOf } from "./canonical";
import type { WorkflowDocument } from "./document";
import {
  type GuardTranslation,
  MachineTranslationError,
  type TranslatedMachine,
  type TranslationDifference,
  translateMachineDefinition,
} from "./translate";

/**
 * RFC-WORKFLOW-006 §7 — the **backfill plan**: a dry run, as a pure function.
 *
 * The migration decision (one-shot backfill vs dual-write) needs a preview an operator can read *before* anything is
 * written, and L29 needs the same computation with a store behind it. So the decision logic lives here, as data in and
 * data out: `planMachineBackfill` takes the definition versions a store would return plus the workflow documents that
 * already exist, and answers, per document, one of:
 *
 * - `create` — no definition of this name exists; author version 1 as a draft;
 * - `reuse` — a **published** version already carries this exact fingerprint; publish nothing;
 * - `new-version` — the name exists with a different content (`fingerprintOf` differs); author the next version.
 *
 * The planner never writes, never reads a database and never touches a clock: `dryRun` is `true` by type, not by
 * convention, so "the script only prints" is a property of the value rather than a promise in a comment. A definition
 * the translator refuses is carried in `refused` with its code and constructs — a backfill that silently skipped a
 * machine it could not translate would leave production half-migrated with no record of why.
 */

/** The minimum a definition row must expose; the store adapter (L29) maps its own shape onto this. */
export interface BackfillSource {
  orgId: string;
  name: string;
  version: number;
  definition: MachineDefinition;
}

/** The minimum an existing workflow definition version must expose. */
export interface BackfillTarget {
  orgId: string;
  name: string;
  version: number;
  /** `fingerprintOf(document)` of the version already stored. */
  fingerprint: string;
  published: boolean;
}

export type BackfillAction = "create" | "reuse" | "new-version";

export interface PlannedDocument {
  orgId: string;
  machine: string;
  machineVersion: number;
  event: string;
  workflowEvent: string;
  documentName: string;
  /** `<machine>/v<version>/<event>` — the stable identity a re-run matches on. */
  identity: string;
  fingerprint: string;
  action: BackfillAction;
  /** Why this action, in one sentence an operator can check. */
  reason: string;
  /** The document that would be authored (absent for `reuse`: the stored one is identical). */
  document?: WorkflowDocument;
}

export interface RefusedDefinition {
  orgId: string;
  machine: string;
  machineVersion: number;
  code: MachineTranslationError["code"];
  constructs: readonly string[];
  message: string;
}

export interface BackfillPlan {
  /** Always true: the planner is a read-only projection. Nothing in this module writes. */
  dryRun: true;
  planVersion: 1;
  sources: number;
  documents: PlannedDocument[];
  refused: RefusedDefinition[];
  counts: Record<BackfillAction, number> & { refused: number };
  /** Every model difference the translations declared, deduplicated by code — the operator's "what changes" list. */
  declaredDifferences: TranslationDifference[];
}

export interface PlanOptions {
  guards?: readonly GuardTranslation[];
}

/**
 * Plan the backfill. Pure and side-effect free: same inputs, same plan.
 *
 * `sources` is every definition **version** the migration must cover (not just the head): an instance pins the version
 * it started on, so a migration that translates only the newest version would strand every older instance.
 */
export function planMachineBackfill(
  sources: readonly BackfillSource[],
  targets: readonly BackfillTarget[],
  options: PlanOptions = {},
): BackfillPlan {
  const documents: PlannedDocument[] = [];
  const refused: RefusedDefinition[] = [];
  const declared: TranslationDifference[] = [];

  for (const source of sources) {
    let translated: TranslatedMachine;
    try {
      translated = translateMachineDefinition(source.definition, options);
    } catch (error) {
      if (!(error instanceof MachineTranslationError)) throw error;
      refused.push({
        orgId: source.orgId,
        machine: source.name,
        machineVersion: source.version,
        code: error.code,
        constructs: error.constructs,
        message: error.message,
      });
      continue;
    }
    for (const difference of translated.report.differences) {
      if (!declared.some((existing) => existing.code === difference.code))
        declared.push(difference);
    }
    for (const entry of translated.documents) {
      const existing = targets
        .filter((target) => target.orgId === source.orgId && target.name === entry.document.name)
        .sort((left, right) => right.version - left.version);
      const published = existing.filter((target) => target.published);
      const identical = published.find((target) => target.fingerprint === entry.fingerprint);
      const nextVersion = (existing[0]?.version ?? 0) + 1;

      if (identical) {
        documents.push({
          orgId: source.orgId,
          machine: source.name,
          machineVersion: source.version,
          event: entry.event,
          workflowEvent: entry.workflowEvent,
          documentName: entry.document.name,
          identity: entry.identity,
          fingerprint: entry.fingerprint,
          action: "reuse",
          reason: `published v${identical.version} already carries this exact document (${entry.fingerprint})`,
        });
        continue;
      }
      if (existing.length === 0) {
        documents.push({
          orgId: source.orgId,
          machine: source.name,
          machineVersion: source.version,
          event: entry.event,
          workflowEvent: entry.workflowEvent,
          documentName: entry.document.name,
          identity: entry.identity,
          fingerprint: entry.fingerprint,
          action: "create",
          reason: "no definition of this name exists; it would be authored as v1 and published",
          document: entry.document,
        });
        continue;
      }
      documents.push({
        orgId: source.orgId,
        machine: source.name,
        machineVersion: source.version,
        event: entry.event,
        workflowEvent: entry.workflowEvent,
        documentName: entry.document.name,
        identity: entry.identity,
        fingerprint: entry.fingerprint,
        action: "new-version",
        reason: `the newest stored version is v${existing[0]?.version}; this content would be authored as v${nextVersion}`,
        document: entry.document,
      });
    }
  }

  const counts: BackfillPlan["counts"] = {
    create: 0,
    reuse: 0,
    "new-version": 0,
    refused: refused.length,
  };
  for (const document of documents) counts[document.action] += 1;

  return {
    dryRun: true,
    planVersion: 1,
    sources: sources.length,
    documents,
    refused,
    counts,
    declaredDifferences: declared,
  };
}

/** The plan as the text a dry run prints: one line per document, then what was refused. */
export function formatBackfillPlan(plan: BackfillPlan): string {
  const lines = [
    `Backfill plan (dry run): ${plan.sources} definition versions → ${plan.documents.length} workflow documents`,
    `  create ${plan.counts.create} · new-version ${plan.counts["new-version"]} · reuse ${plan.counts.reuse} · refused ${plan.counts.refused}`,
    "",
    "| Action | Document | From | Fingerprint |",
    "|---|---|---|---|",
  ];
  for (const document of plan.documents) {
    lines.push(
      `| ${document.action} | ${document.documentName} | ${document.identity} | ${document.fingerprint} |`,
    );
  }
  if (plan.refused.length > 0) {
    lines.push("", "Refused (a definition the target model cannot express — never skipped):", "");
    for (const definition of plan.refused) {
      lines.push(
        `- ${definition.machine} v${definition.machineVersion}: \`${definition.code}\` — ${definition.constructs.join("; ")}`,
      );
    }
  }
  return lines.join("\n");
}

/** A quick content check a caller can use without re-translating: is this the document the plan expects? */
export function planFingerprintOf(document: WorkflowDocument): string {
  return fingerprintOf(document);
}
