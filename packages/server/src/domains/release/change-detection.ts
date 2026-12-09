import { digestOf } from "../../platform/utils/canonical-json";
import type { ReleaseArtifactKind, ReleaseDTO } from "./ports";

/**
 * Release-gate change detection and skip keys (RFC-RELEASE-GATE §3, gaps G4/G5).
 *
 * A release is not "run every check". It is "run the checks the change can plausibly break, plus the invariants
 * that must always hold" (§3). That needs an answer to one question per gate: *can this release change what this
 * gate observes?* The answer is a fact about content, so it is computed from content: the content digests of the
 * artifacts the gate reads, compared with the release currently serving (the control).
 *
 * Two rules from §3 are encoded here rather than in prose:
 *
 *  - a result may be reused only when `specHash @ releaseId @ checksVersion` all match, so a new `releaseId` never
 *    inherits a previous decision and a new `checksVersion` invalidates every key;
 *  - an input we cannot read is `unknown`, never "unchanged" — a gate that might be affected must run.
 *
 * The gate catalogue is the RFC §3 table's "Required checks" column. Two rows may share an input (the client bundle
 * carries the renderer, the blocks and the catalogue in this monorepo), and then they share their fate: that is a
 * property of how the release is built, not a defect in the map.
 */

/** RFC §3 change classes. `docs_only` is not a class here: it is "no gated artifact ships", i.e. no gate required. */
export type ReleaseChangeClass =
  | "renderer"
  | "block_catalog"
  | "aggregate_type_definition"
  | "server_domain"
  | "event_api"
  | "schema_migration"
  | "config_infra";

/** A stable gate key. One key per row of the §3 map, so a decision is attributable to one family of checks. */
export type ReleaseGateKey =
  | "render"
  | "differential"
  | "catalog"
  | "runtime"
  | "contracts"
  | "migration"
  | "environment";

export type ReleaseGateSpec = {
  readonly key: ReleaseGateKey;
  readonly changeClasses: readonly ReleaseChangeClass[];
  /** The §3 row's required checks, by the ids the eval catalogue uses where one exists. */
  readonly checks: readonly string[];
  /** Every artifact kind whose content the gate reads. A gate is unaffected only when all of them match. */
  readonly inputs: readonly ReleaseArtifactKind[];
  /**
   * The gate is a precondition, not a consequence of the change (RFC §6.8, §10): it must run for every release, so
   * "nothing changed" can never make it skippable. Environment conformance is one — the Secret-pruning incident ran
   * a pod that was `Running` and could reach nothing, with no artifact diff to blame.
   */
  readonly alwaysRequired?: boolean;
  /**
   * RFC §5 rule 3: `unverified` is not allowed for a gate that crosses a boundary. When this gate is required and
   * detection did not prove it unchanged, a missing/unverified result is a **block**, not an acknowledgement.
   * Migration sets and event/API contracts are the two the RFC names.
   */
  readonly mustVerify?: boolean;
};

/**
 * The change-impact map, in the RFC's own order.
 *
 * `aggregate` reads the server image because aggregate definitions ship inside it; a definition cannot change without
 * the artifact that carries it changing. `contracts` reads both the server and the worker image because either can
 * emit an event or serve a route. `environment` reads `config` and is **always required** — a config-only release
 * still needs conformance, and an unchanged one needs it too (§6.8 lists it as a promotion precondition).
 */
export const RELEASE_GATES: readonly ReleaseGateSpec[] = [
  {
    key: "render",
    changeClasses: ["renderer"],
    checks: ["B1.render", "B2.overflow", "B3.a11y"],
    inputs: ["client_bundle"],
  },
  {
    key: "differential",
    changeClasses: ["renderer"],
    checks: ["diff.render"],
    inputs: ["client_bundle"],
  },
  {
    key: "catalog",
    changeClasses: ["block_catalog"],
    checks: ["M5.vocabulary"],
    inputs: ["client_bundle"],
  },
  {
    key: "runtime",
    changeClasses: ["aggregate_type_definition", "server_domain"],
    checks: ["M4.runtime", "B5.behaviour"],
    inputs: ["server_image"],
  },
  {
    key: "contracts",
    changeClasses: ["event_api", "server_domain"],
    checks: ["contract.events", "contract.routes", "R1.resolve"],
    inputs: ["server_image", "worker_image"],
    // §5 rule 3: a release that changes a contract boundary must be verified, never acknowledged.
    mustVerify: true,
  },
  {
    key: "migration",
    changeClasses: ["schema_migration"],
    checks: ["migration.rehearsal", "data.invariants"],
    inputs: ["migration_set"],
    // §5 rule 3: destructive/forward migrations are not eligible for an acknowledgement.
    mustVerify: true,
  },
  {
    key: "environment",
    changeClasses: ["config_infra"],
    checks: ["env.readiness", "env.keys", "env.migrations"],
    inputs: ["config", "server_image"],
    alwaysRequired: true,
  },
] as const;

/**
 * A release unit as change detection sees it: identity plus the content digest of every artifact that shipped.
 *
 * Built from the release record, which is the truth of what ships — a definition or config change that did not
 * change its artifact is not in the release and cannot be detected from it.
 */
export type ReleaseUnit = {
  readonly releaseId: string;
  readonly checksVersion: string;
  readonly artifacts: Readonly<Partial<Record<ReleaseArtifactKind, string>>>;
};

export function releaseUnitOf(release: ReleaseDTO): ReleaseUnit {
  const artifacts: Partial<Record<ReleaseArtifactKind, string>> = {};
  for (const artifact of release.artifacts) artifacts[artifact.kind] = artifact.digest;
  return {
    releaseId: release.id,
    checksVersion: release.checksVersion,
    artifacts,
  };
}

export type GateChangeStatus = "changed" | "unchanged" | "unknown";

export type GateChangeReason =
  | "input_changed"
  | "checks_version_changed"
  | "unchanged_since_control"
  | "always_required"
  | "no_control_release"
  | "control_is_candidate"
  | "not_required";

/** One content input as the candidate declares it. `digest` is null when the release does not ship it. */
export type ResolvedGateInput = {
  readonly label: ReleaseArtifactKind;
  readonly digest: string | null;
};

export type GateChange = {
  readonly gateKey: ReleaseGateKey;
  /** False when neither the candidate nor the control ships anything this gate reads. */
  readonly required: boolean;
  readonly status: GateChangeStatus;
  readonly reason: GateChangeReason;
  /** Hash of exactly the inputs this gate reads. Null when the gate is not required. */
  readonly specHash: string | null;
  /** `specHash@releaseId@checksVersion` when the gate may be skipped by key, else null. */
  readonly skipKey: string | null;
  /** The release the comparison was made against; null when there was no control. */
  readonly basisReleaseId: string | null;
  readonly checks: readonly string[];
  readonly inputs: readonly ResolvedGateInput[];
};

/** A gate that change detection proved unaffected and therefore did not need to run. */
export type GateSkip = {
  readonly gateKey: ReleaseGateKey;
  readonly skipKey: string;
  readonly reason: GateChangeReason;
  readonly basisReleaseId: string | null;
};

export type GatePlan = {
  readonly releaseId: string;
  readonly checksVersion: string;
  readonly controlReleaseId: string | null;
  readonly gates: readonly GateChange[];
  readonly skips: readonly GateSkip[];
};

function digestOfInput(input: ReleaseArtifactKind, unit: ReleaseUnit): string | null {
  const digest = unit.artifacts[input];
  return typeof digest === "string" && digest.trim() ? digest : null;
}

/**
 * Domain-scoped digest of the exact inputs a gate reads, for one release.
 *
 * `digestOf` (RFC §3's `specHash`) rather than a bare JSON string: two gates must not be able to swap hashes, and
 * the domain string is what makes that impossible. Key order is canonicalised inside `canonicalizeJson`, so the
 * same inputs always produce the same hash and a timestamp cannot change it.
 */
export function gateSpecHash(gate: ReleaseGateSpec, unit: ReleaseUnit): string {
  return digestOf(
    {
      gate: gate.key,
      inputs: gate.inputs.map((input) => [input, digestOfInput(input, unit)]),
    },
    "release.gate.spec",
  );
}

/** RFC §3's reuse key. All three parts are load-bearing: content, the release, and what "verified" means. */
export function gateSkipKey(input: {
  specHash: string;
  releaseId: string;
  checksVersion: string;
}): string {
  return `${input.specHash}@${input.releaseId}@${input.checksVersion}`;
}

type InputComparison = "same" | "changed";

/**
 * Compare one input across the two releases.
 *
 * An artifact the candidate stopped shipping (or started shipping) is a **change**, not a gap: the release set is
 * what actually ships. `checksVersion` is not an input — it is the third part of the key, handled by the caller.
 */
function compareInput(
  input: ReleaseArtifactKind,
  candidate: ReleaseUnit,
  control: ReleaseUnit,
): InputComparison {
  return digestOfInput(input, candidate) === digestOfInput(input, control) ? "same" : "changed";
}

/**
 * Which gates this release changed, per gate.
 *
 * Precedence, and why:
 *  1. a gate neither release feeds is `not_required` — unless it is `alwaysRequired`, which no release can waive;
 *  2. without a control every required gate is `unknown`: there is nothing to compare against, and "first release"
 *     is not evidence that the gate is unaffected;
 *  3. a gate compared against *its own release* is `unknown` too: the comparison is circular, so it proves nothing;
 *  4. a `checksVersion` change makes every required gate `changed`, because the expectations themselves moved;
 *  5. otherwise the gate is `unchanged` only when every input it reads matches — and an `alwaysRequired` gate is
 *     still never given a skip key: "unchanged" is a fact about the inputs, not permission to skip a precondition.
 */
export function detectGateChanges(candidate: ReleaseUnit, control: ReleaseUnit | null): GatePlan {
  const gates: GateChange[] = [];
  const skips: GateSkip[] = [];
  const comparable = control !== null && control.releaseId !== candidate.releaseId;

  for (const gate of RELEASE_GATES) {
    const alwaysRequired = gate.alwaysRequired === true;
    const inputs: ResolvedGateInput[] = gate.inputs.map((input) => ({
      label: input,
      digest: digestOfInput(input, candidate),
    }));

    const required =
      alwaysRequired ||
      gate.inputs.some((input) => digestOfInput(input, candidate) !== null) ||
      (control !== null && gate.inputs.some((input) => digestOfInput(input, control) !== null));

    if (!required) {
      gates.push({
        gateKey: gate.key,
        required: false,
        status: "unchanged",
        reason: "not_required",
        specHash: null,
        skipKey: null,
        basisReleaseId: control?.releaseId ?? null,
        checks: gate.checks,
        inputs,
      });
      continue;
    }

    const specHash = gateSpecHash(gate, candidate);
    const status = classify(gate, candidate, control, comparable);
    const skippable = status === "unchanged" && !alwaysRequired;
    const change: GateChange = {
      gateKey: gate.key,
      required: true,
      status,
      reason:
        status !== "unchanged"
          ? reasonFor(status, candidate, control)
          : alwaysRequired
            ? "always_required"
            : "unchanged_since_control",
      specHash,
      skipKey: skippable
        ? gateSkipKey({
            specHash,
            releaseId: candidate.releaseId,
            checksVersion: candidate.checksVersion,
          })
        : null,
      basisReleaseId: control?.releaseId ?? null,
      checks: gate.checks,
      inputs,
    };
    gates.push(change);
    if (change.skipKey) {
      skips.push({
        gateKey: gate.key,
        skipKey: change.skipKey,
        reason: change.reason,
        basisReleaseId: change.basisReleaseId,
      });
    }
  }

  return {
    releaseId: candidate.releaseId,
    checksVersion: candidate.checksVersion,
    controlReleaseId: control?.releaseId ?? null,
    gates,
    skips,
  };
}

function classify(
  gate: ReleaseGateSpec,
  candidate: ReleaseUnit,
  control: ReleaseUnit | null,
  comparable: boolean,
): GateChangeStatus {
  if (!control || !comparable) return "unknown";
  if (candidate.checksVersion !== control.checksVersion) return "changed";
  return gate.inputs.every((input) => compareInput(input, candidate, control) === "same")
    ? "unchanged"
    : "changed";
}

function reasonFor(
  status: GateChangeStatus,
  candidate: ReleaseUnit,
  control: ReleaseUnit | null,
): GateChangeReason {
  if (!control) return "no_control_release";
  if (control.releaseId === candidate.releaseId) return "control_is_candidate";
  if (status === "changed") {
    return candidate.checksVersion !== control.checksVersion
      ? "checks_version_changed"
      : "input_changed";
  }
  // Unreachable through `classify`: an unclassified gate is compared, never assumed unchanged.
  return "input_changed";
}
