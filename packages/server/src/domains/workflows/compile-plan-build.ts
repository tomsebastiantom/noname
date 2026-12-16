import type { StateMachineDefinition } from "@noname/contracts";
import {
  type CompilationDifference,
  type CompiledStateMachine,
  compareCodepoints,
  compileStateMachineDefinition,
  type GuardTranslation,
} from "./compile";
import type { WorkflowDocument } from "./document";
import { sameSource, type WorkflowDocumentSource } from "./ports";

/**
 * RFC-WORKFLOW-006 §7 / RFC-WORKFLOW-008 §4 — the **estate translation plan**: a dry run, as a pure function.
 *
 * The plan needs a preview an operator can read *before* anything is written, and the publish path needs the same
 * computation with a store behind it. So the decision logic lives here, as data in and data out:
 * `buildCompilationPlan` takes the definition versions a store would return plus the workflow documents that
 * already exist, and answers, per document, one of:
 *
 * - `create` — no document of this name exists; author version 1;
 * - `reuse` — a **published** version already carries this exact fingerprint; publish nothing;
 * - `publish` — a version with this exact fingerprint is stored but was never published (a crash between author and
 *   publish); publish it rather than authoring a duplicate;
 * - `new-version` — the name exists with different content (or is only planned); author the next version.
 *
 * The planner never writes, never reads a database and never touches a clock: `dryRun` is `true` by type, not by
 * convention, so "the plan only prints" is a property of the value rather than a promise in a comment.
 *
 * **The plan is a running ledger, not a per-source query.** Sources are processed by state machine name and then version
 * ascending, and every decision is taken against what the store holds **plus what the plan has already decided**: two
 * pinned versions of one machine are two versions of the same documents (v1 then v2), not two `create`s racing for one
 * name. A definition the translator refuses, and a document name two different source constructs claim, are both
 * carried explicitly — a translation that silently skipped either would leave an estate half-published with no record of
 * why.
 */

/** The minimum a definition row must expose; the store adapter (L29) maps its own shape onto this. */
export interface CompilationSource {
  orgId: string;
  name: string;
  version: number;
  definition: StateMachineDefinition;
}

/** The minimum an existing workflow definition version must expose. */
export interface CompilationTarget {
  orgId: string;
  name: string;
  version: number;
  /** `fingerprintOf(document)` of the version already stored. */
  fingerprint: string;
  published: boolean;
  /** The stored row's provenance. A content match from another source version is not this document. */
  source: WorkflowDocumentSource | null;
}

export type CompilationAction = "create" | "new-version" | "publish" | "reuse";

export interface PlannedDocument {
  orgId: string;
  stateMachine: string;
  stateMachineVersion: number;
  event: string;
  workflowEvent: string;
  documentName: string;
  /** The workflow version this plan would leave in place: authored (`create`/`new-version`) or published. */
  version: number;
  /** `<state machine>/v<version>/<event>` — the stable identity a re-run matches on. */
  identity: string;
  fingerprint: string;
  action: CompilationAction;
  /** Why this action, in one sentence an operator can check. */
  reason: string;
  /** The document that would be authored (absent for `reuse`/`publish`: the stored one is identical). */
  document?: WorkflowDocument;
  /** The exact provenance this planned document carries. A reused or published row must match it. */
  source: WorkflowDocumentSource;
}

export interface RefusedDefinition {
  orgId: string;
  stateMachine: string;
  stateMachineVersion: number;
  code: string;
  constructs: readonly string[];
  message: string;
}

/** Two different source constructs claiming one document name: one would overwrite the other. */
export interface CompilationCollision {
  orgId: string;
  documentName: string;
  /** The `<state machine>/<event>` spellings that collide, sorted. */
  identities: string[];
}

export interface CompilationPlan {
  /** Always true: the planner is a read-only projection. Nothing in this module writes. */
  dryRun: true;
  /** 2: adds `version`, the `publish` action and `collisions` (round 2 of the lane). */
  planVersion: 2;
  sources: number;
  documents: PlannedDocument[];
  refused: RefusedDefinition[];
  collisions: CompilationCollision[];
  counts: Record<CompilationAction, number> & { refused: number; collision: number };
  /** Every model difference the translations declared, deduplicated by code **and** detail. */
  declaredDifferences: CompilationDifference[];
}

export interface PlanOptions {
  guards?: readonly GuardTranslation[];
}

function planKey(orgId: string, documentName: string): string {
  return `${orgId}\u0000${documentName}`;
}

function identityBase(stateMachine: string, event: string): string {
  return `${stateMachine}\u0000${event}`;
}

/**
 * Plan the estate translation. Pure: same inputs, same plan.
 *
 * `sources` is every definition **version** the estate must cover (not just the head): an instance pins the version
 * it started on, so a translation that covered only the newest version would strand every older instance.
 */
export function buildCompilationPlan(
  sources: readonly CompilationSource[],
  targets: readonly CompilationTarget[],
  options: PlanOptions = {},
): CompilationPlan {
  // Deterministic order, and *version ascending within a name*: v1 must be decided before v2 so v2 sees v1 in the plan.
  const ordered = [...sources].sort(
    (left, right) =>
      compareCodepoints(left.name, right.name) ||
      left.version - right.version ||
      compareCodepoints(left.orgId, right.orgId),
  );

  const documents: PlannedDocument[] = [];
  const refused: RefusedDefinition[] = [];
  const collisions: CompilationCollision[] = [];
  const declared: CompilationDifference[] = [];
  /** What the plan has already decided, per (orgId, documentName) — the ledger that makes a re-run converge. */
  const planned = new Map<string, PlannedDocument[]>();
  const collided = new Set<string>();

  for (const source of ordered) {
    let translated: CompiledStateMachine;
    try {
      translated = compileStateMachineDefinition(source.definition, options);
    } catch (error) {
      // A refusal is per definition, not a whole-plan abort, and it is never silent.
      refused.push({
        orgId: source.orgId,
        stateMachine: source.name,
        stateMachineVersion: source.version,
        code: error instanceof Error && "code" in error ? String(error.code) : "invalid_definition",
        constructs:
          error instanceof Error && "constructs" in error
            ? (error.constructs as readonly string[])
            : [],
        message: error instanceof Error ? error.message : String(error),
      });
      continue;
    }
    for (const difference of translated.report.differences) {
      if (
        !declared.some(
          (existing) => existing.code === difference.code && existing.detail === difference.detail,
        )
      ) {
        declared.push(difference);
      }
    }

    for (const entry of translated.documents) {
      const key = planKey(source.orgId, entry.document.name);
      const plannedSame = planned.get(key) ?? [];
      const stored = targets
        .filter((target) => target.orgId === source.orgId && target.name === entry.document.name)
        .sort((left, right) => left.version - right.version);

      // A different construct (state machine or event) claiming this document name would overwrite the other. The plan is
      // ordered (name, then version), so the **first** identity is planned and every later one is refused with a
      // collision record: a deterministic winner is what makes a re-run converge, and the collision count is what gates
      // the migration (a non-zero count means two definitions cannot both be translated).
      const base = identityBase(source.name, entry.event);
      const otherBase = plannedSame.find(
        (existing) => identityBase(existing.stateMachine, existing.event) !== base,
      );
      if (otherBase) {
        if (!collided.has(key)) {
          collided.add(key);
          collisions.push({
            orgId: source.orgId,
            documentName: entry.document.name,
            identities: [...new Set([base, identityBase(otherBase.stateMachine, otherBase.event)])]
              .map((identity) => identity.replace("\u0000", "/"))
              .sort(compareCodepoints),
          });
        }
        continue;
      }

      const knownVersions = [
        ...stored.map((target) => target.version),
        ...plannedSame.map((document) => document.version),
      ];
      const nextVersion = (knownVersions.length > 0 ? Math.max(...knownVersions) : 0) + 1;
      const plannedSource: WorkflowDocumentSource = {
        stateMachine: source.name,
        stateMachineVersion: source.version,
        event: entry.event,
      };
      const sameFingerprint = stored
        .filter(
          (target) =>
            target.fingerprint === entry.fingerprint && sameSource(target.source, plannedSource),
        )
        .sort((left, right) => right.version - left.version);

      const decision = decide({
        publishedMatch: sameFingerprint.find((target) => target.published),
        unpublishedMatch: sameFingerprint[0],
        storedVersions: stored.length,
        plannedVersions: plannedSame.length,
        nextVersion,
      });

      const plan: PlannedDocument = {
        orgId: source.orgId,
        stateMachine: source.name,
        stateMachineVersion: source.version,
        event: entry.event,
        workflowEvent: entry.workflowEvent,
        documentName: entry.document.name,
        version: decision.version,
        identity: entry.identity,
        fingerprint: entry.fingerprint,
        action: decision.action,
        reason: decision.reason,
        source: plannedSource,
        ...(decision.authored ? { document: entry.document } : {}),
      };
      documents.push(plan);
      planned.set(key, [...plannedSame, plan]);
    }
  }

  const counts: CompilationPlan["counts"] = {
    create: 0,
    "new-version": 0,
    publish: 0,
    reuse: 0,
    refused: refused.length,
    collision: collisions.length,
  };
  for (const document of documents) counts[document.action] += 1;

  return {
    dryRun: true,
    planVersion: 2,
    sources: sources.length,
    documents,
    refused,
    collisions,
    counts,
    declaredDifferences: declared,
  };
}

interface DecisionInput {
  publishedMatch: CompilationTarget | undefined;
  unpublishedMatch: CompilationTarget | undefined;
  storedVersions: number;
  plannedVersions: number;
  nextVersion: number;
}

interface Decision {
  action: CompilationAction;
  version: number;
  reason: string;
  authored: boolean;
}

/**
 * The one place the four answers are decided.
 *
 * The `publish` arm exists because author → publish is **two** writes: a crash between them leaves a stored version
 * whose content is already right and whose lifecycle is not. Calling that `new-version` would mint a v2 for content
 * that is already at v1, and every re-run of the translation would mint another — the plan would not converge after a
 * partial failure, which is the property RFC-006 §4 D6 relies on.
 */
function decide(input: DecisionInput): Decision {
  if (input.publishedMatch) {
    return {
      action: "reuse",
      version: input.publishedMatch.version,
      reason: `published v${input.publishedMatch.version} already carries this exact document`,
      authored: false,
    };
  }
  if (input.unpublishedMatch) {
    return {
      action: "publish",
      version: input.unpublishedMatch.version,
      reason: `v${input.unpublishedMatch.version} is stored with this exact document but was never published (a crash between author and publish)`,
      authored: false,
    };
  }
  if (input.storedVersions === 0 && input.plannedVersions === 0) {
    return {
      action: "create",
      version: 1,
      reason: "no definition of this name exists; it would be authored as v1 and published",
      authored: true,
    };
  }
  return {
    action: "new-version",
    version: input.nextVersion,
    reason: `the newest known version is v${input.nextVersion - 1}; this content would be authored as v${input.nextVersion}`,
    authored: true,
  };
}

/** The plan as the text a dry run prints: one line per document, then what was refused or collided. */
export function formatCompilationPlan(plan: CompilationPlan): string {
  const lines = [
    `Compilation plan v${plan.planVersion} (dry run): ${plan.sources} definition versions → ${plan.documents.length} workflow documents`,
    `  create ${plan.counts.create} · new-version ${plan.counts["new-version"]} · publish ${plan.counts.publish} · reuse ${plan.counts.reuse} · refused ${plan.counts.refused} · collision ${plan.counts.collision}`,
    "",
    "| Action | Document | Version | From | Fingerprint |",
    "|---|---|---|---|---|",
  ];
  for (const document of plan.documents) {
    lines.push(
      `| ${document.action} | ${document.documentName} | v${document.version} | ${document.identity} | ${document.fingerprint} |`,
    );
  }
  if (plan.refused.length > 0) {
    lines.push("", "Refused (a definition the target model cannot express — never skipped):", "");
    for (const definition of plan.refused) {
      lines.push(
        `- ${definition.stateMachine} v${definition.stateMachineVersion}: \`${definition.code}\` — ${definition.constructs.join("; ")}`,
      );
    }
  }
  if (plan.collisions.length > 0) {
    lines.push(
      "",
      "Collisions (two constructs claim one document name — planned once, deterministically, for the first identity; both are reported):",
      "",
    );
    for (const collision of plan.collisions) {
      lines.push(
        `- ${collision.documentName} (${collision.orgId}) ← ${collision.identities.join(", ")}`,
      );
    }
  }
  return lines.join("\n");
}
