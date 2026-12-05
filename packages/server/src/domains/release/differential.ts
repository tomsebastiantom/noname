import { ContractError } from "../../kernel/errors/domain-error";
import { type GatePlan, RELEASE_GATES, type ReleaseGateKey } from "./change-detection";

/**
 * The differential protocol's four result shapes (RFC-RELEASE-GATE §4/§9/§10).
 *
 * E1 answered *which gates this release can affect*. This module answers the other half: **what the checks
 * observed**, and how those observations become gate outcomes. The shapes are the RFC's own four families:
 *
 *   - `DiffSummary`       - candidate vs control on the same snapshot (§4);
 *   - `ContractResult`    - event/API contracts (§9);
 *   - `DataCheckResult`   - migration rehearsal and data invariants (§9);
 *   - `ConformanceResult` - environment conformance (§10).
 *
 * Three properties are structural, not conventions:
 *
 *  1. **A result is evidence, never a verdict.** The fold still decides; this module only maps observations to a
 *     gate outcome. No shape here can carry `pass` for the release as a whole.
 *  2. **Absence is not success.** A family that is not reported is not "fine" - it is simply not run, and the
 *     plan's `unverified` stands. A family that *is* reported but omits a declared check is unverified too.
 *  3. **Unknown fails closed.** A check id the gate does not declare cannot verify anything (unverified), and if
 *     it reports a failure it still blocks: a failure outside the catalogue is a real observation, and dropping it
 *     would launder it into a green gate.
 */

export type DifferentialCheckStatus = "pass" | "fail" | "unverified";

export type DiffClassification = "identical" | "expected" | "regression" | "unverifiable";

/** The fields RFC §4 names as compared. Kept closed: a field nobody agreed to compare is not noise to ignore. */
export type DiffField = "status" | "title" | "body" | "nodes" | "overflow" | "console" | "a11y";

export type DiffDifference = {
  readonly field: DiffField;
  readonly control: string;
  readonly candidate: string;
};

export type DiffSample = {
  readonly tenantId: string;
  readonly route: string;
  readonly width: number;
  readonly classification: DiffClassification;
  /** Empty for `identical`; for a reviewed `expected` change it records what changed and why it was allowed. */
  readonly differences: readonly DiffDifference[];
};

export type DiffCounts = {
  readonly identical: number;
  readonly expected: number;
  readonly regression: number;
  readonly unverifiable: number;
};

export type DiffSummary = {
  readonly controlReleaseId: string;
  readonly candidateReleaseId: string;
  readonly checksVersion: string;
  /** The reviewed allowlist version that let `expected` pass; null when no allowlist applied. */
  readonly allowlistVersion: string | null;
  /** When the allowlist stops applying (ISO instant); required whenever a sample is `expected`. */
  readonly allowlistExpiresAt: string | null;
  readonly samples: readonly DiffSample[];
  /** Derived from `samples`, never supplied by a writer. */
  readonly counts: DiffCounts;
};

export type ContractResult = {
  /** One of the gate's declared checks, e.g. `contract.events`. */
  readonly checkId: string;
  readonly status: DifferentialCheckStatus;
  readonly detail: string;
  /** Events/routes the check verified, bounded by the check itself. */
  readonly subjects: readonly string[];
};

export type DataCheckResult = {
  readonly checkId: string;
  readonly status: DifferentialCheckStatus;
  readonly detail: string;
  /** Row counts before/after the rehearsal; null when the check does not compare rows. */
  readonly rowsBefore: number | null;
  readonly rowsAfter: number | null;
};

export type ConformanceResult = {
  readonly checkId: string;
  readonly status: DifferentialCheckStatus;
  readonly detail: string;
};

/** The four families, all optional: absence means "the run did not report this", which stays unverified. */
export type DifferentialEvidence = {
  readonly diff?: DiffSummary;
  readonly contracts?: readonly ContractResult[];
  readonly data?: readonly DataCheckResult[];
  readonly environment?: readonly ConformanceResult[];
};

/** Which gate each family speaks for. Declared once so the fold, the contract and the reader cannot disagree. */
export const DIFFERENTIAL_FAMILY_GATE = {
  diff: "differential",
  contracts: "contracts",
  data: "migration",
  environment: "environment",
} as const satisfies Record<keyof DifferentialEvidence, ReleaseGateKey>;

/** One derived gate outcome. Deliberately only the three statuses a check can produce. */
export type DifferentialOutcome = {
  readonly gateKey: ReleaseGateKey;
  readonly status: DifferentialCheckStatus;
  readonly failingCheckIds: readonly string[];
};

/** The slice of a gate plan this module reads. Narrow on purpose: a derived outcome does not depend on hashes. */
export type DifferentialPlanView = {
  readonly releaseId: string;
  readonly checksVersion: string;
  readonly controlReleaseId: string | null;
  readonly gateKeys: readonly ReleaseGateKey[];
};

export function differentialPlanView(plan: GatePlan): DifferentialPlanView {
  return {
    releaseId: plan.releaseId,
    checksVersion: plan.checksVersion,
    controlReleaseId: plan.controlReleaseId,
    gateKeys: plan.gates.map((gate) => gate.gateKey),
  };
}

const DIFF_CLASSIFICATIONS = {
  identical: "identical",
  expected: "expected",
  regression: "regression",
  unverifiable: "unverifiable",
} as const satisfies Record<DiffClassification, DiffClassification>;

const DIFF_FIELDS = {
  status: "status",
  title: "title",
  body: "body",
  nodes: "nodes",
  overflow: "overflow",
  console: "console",
  a11y: "a11y",
} as const satisfies Record<DiffField, DiffField>;

const CHECK_STATUSES = {
  pass: "pass",
  fail: "fail",
  unverified: "unverified",
} as const satisfies Record<DifferentialCheckStatus, DifferentialCheckStatus>;

/**
 * RFC §13 Q1's minimum sample: 3 tenants x top 4 routes x 2 widths. A diff below it has not covered the surface
 * the release can break, so it is unverified rather than a pass - even when every sample it did take is identical.
 * A regression or an unrenderable sample still decides first: under-coverage never masks a failure.
 */
export const MIN_DIFF_SAMPLES = 24;

/** Envelope bounds: the reader refuses a blob that could only be hand-edited or produced by a runaway runner. */
export const DIFFERENTIAL_LIMITS = {
  samples: 500,
  differences: 50,
  detail: 2000,
  subjects: 100,
  checkId: 200,
  label: 500,
} as const;

/** How a derivation resolves each gate's declared checks. Read-back passes the stored row's checks. */
export type DifferentialDerivationOptions = {
  /** The instant the decision is judged at. Defaults to now; read-back passes the record's `recordedAt`. */
  readonly asOf?: Date;
  /** The checks a gate declares, when the decision being re-derived stored them. Null falls back to the catalogue. */
  readonly checksFor?: (gateKey: ReleaseGateKey) => readonly string[] | null;
};

function checksOf(
  gateKey: ReleaseGateKey,
  options: DifferentialDerivationOptions = {},
): readonly string[] {
  return options.checksFor?.(gateKey) ?? liveChecksOf(gateKey);
}

function liveChecksOf(gateKey: ReleaseGateKey): readonly string[] {
  return RELEASE_GATES.find((gate) => gate.key === gateKey)?.checks ?? [];
}

/** Counts are a view of the samples, so two places can never report different totals for one summary. */
export function countDiffSamples(samples: readonly DiffSample[]): DiffCounts {
  const counts = { identical: 0, expected: 0, regression: 0, unverifiable: 0 };
  for (const sample of samples) counts[sample.classification] += 1;
  return counts;
}

/** Replace whatever counts a producer stated with the ones its samples imply. Counts are never trusted input. */
export function normalizeDiffSummary(diff: DiffSummary): DiffSummary {
  return { ...diff, samples: [...diff.samples], counts: countDiffSamples(diff.samples) };
}

export function normalizeDifferentialEvidence(
  evidence: DifferentialEvidence,
): DifferentialEvidence {
  return {
    ...(evidence.diff ? { diff: normalizeDiffSummary(evidence.diff) } : {}),
    ...(evidence.contracts ? { contracts: [...evidence.contracts] } : {}),
    ...(evidence.data ? { data: [...evidence.data] } : {}),
    ...(evidence.environment ? { environment: [...evidence.environment] } : {}),
  };
}

export function isDifferentialEvidenceEmpty(evidence: DifferentialEvidence): boolean {
  return (
    evidence.diff === undefined &&
    evidence.contracts === undefined &&
    evidence.data === undefined &&
    evidence.environment === undefined
  );
}

/**
 * The gate outcomes the evidence supports, one per reported family.
 *
 * Only families that were actually reported produce an outcome. That is what lets a skipped gate stay skipped:
 * "the runner said nothing about this family" is not a claim about the release, so the plan's own outcome stands.
 */
export function deriveDifferentialOutcomes(
  plan: DifferentialPlanView,
  evidence: DifferentialEvidence,
  options: DifferentialDerivationOptions = {},
): DifferentialOutcome[] {
  const outcomes: DifferentialOutcome[] = [];
  if (evidence.diff !== undefined) {
    outcomes.push({
      gateKey: DIFFERENTIAL_FAMILY_GATE.diff,
      ...classifyDiff(plan, evidence.diff, options),
    });
  }
  if (evidence.contracts !== undefined) {
    outcomes.push(classifyChecks(DIFFERENTIAL_FAMILY_GATE.contracts, evidence.contracts, options));
  }
  if (evidence.data !== undefined) {
    outcomes.push(classifyChecks(DIFFERENTIAL_FAMILY_GATE.data, evidence.data, options));
  }
  if (evidence.environment !== undefined) {
    outcomes.push(
      classifyChecks(DIFFERENTIAL_FAMILY_GATE.environment, evidence.environment, options),
    );
  }
  return outcomes.filter((outcome) => plan.gateKeys.includes(outcome.gateKey));
}

/**
 * §4 classification.
 *
 * A diff that names another candidate, another basis or another checks version cannot verify **this** decision:
 * the comparison would be about a different release, so it is unverified rather than trusted or discarded. A
 * self-comparison is unverified for the same reason. An empty sample set is unverified because nothing was
 * compared.
 *
 * `expected` is not a synonym for `identical`. It passes only with a reviewed allowlist that names a version,
 * expires in the future, and explains each expected sample; a missing or expired allowlist is unverified. A diff
 * below RFC §13 Q1's minimum sample is also unverified - under-coverage is not a clean comparison.
 */
function classifyDiff(
  plan: DifferentialPlanView,
  diff: DiffSummary,
  options: DifferentialDerivationOptions,
): { status: DifferentialCheckStatus; failingCheckIds: readonly string[] } {
  const checkId = checksOf(DIFFERENTIAL_FAMILY_GATE.diff, options)[0] ?? "diff.render";
  if (
    diff.candidateReleaseId !== plan.releaseId ||
    diff.checksVersion !== plan.checksVersion ||
    plan.controlReleaseId === null ||
    plan.controlReleaseId === plan.releaseId ||
    diff.controlReleaseId !== plan.controlReleaseId
  ) {
    return { status: "unverified", failingCheckIds: [] };
  }
  if (diff.samples.length === 0) return { status: "unverified", failingCheckIds: [] };
  // A regression decides before coverage: a real failure must not be masked by an incomplete sample.
  if (diff.samples.some((sample) => sample.classification === "regression")) {
    return { status: "fail", failingCheckIds: [checkId] };
  }
  if (diff.samples.some((sample) => sample.classification === "unverifiable")) {
    return { status: "unverified", failingCheckIds: [] };
  }

  const expected = diff.samples.filter((sample) => sample.classification === "expected");
  if (expected.length > 0) {
    if (!diff.allowlistVersion || !diff.allowlistExpiresAt) {
      return { status: "unverified", failingCheckIds: [] };
    }
    const expires = Date.parse(diff.allowlistExpiresAt);
    if (Number.isNaN(expires) || expires <= (options.asOf ?? new Date()).getTime()) {
      return { status: "unverified", failingCheckIds: [] };
    }
    if (expected.some((sample) => sample.differences.length === 0)) {
      return { status: "unverified", failingCheckIds: [] };
    }
  }

  if (diff.samples.length < MIN_DIFF_SAMPLES) {
    return { status: "unverified", failingCheckIds: [] };
  }
  // `identical` and allowlisted `expected` both pass, and the allowlist is recorded in the summary.
  return { status: "pass", failingCheckIds: [] };
}

/**
 * Fold one check family against the checks its gate declares.
 *
 * The declared list is the denominator, so a runner cannot pass a gate by reporting a subset: a declared check
 * that is absent is unverified. A check id the gate does not declare is not evidence for it - it is unverified
 * when it passes, but it **fails** the gate when it reports a failure. That asymmetry is the fail-closed rule:
 * unknown evidence may never help, and may always hurt.
 */
function classifyChecks(
  gateKey: ReleaseGateKey,
  results: readonly { readonly checkId: string; readonly status: DifferentialCheckStatus }[],
  options: DifferentialDerivationOptions = {},
): DifferentialOutcome {
  const expected = checksOf(gateKey, options);
  // No declared checks means this build cannot say what would verify the gate; that is unverified, not a pass.
  if (expected.length === 0) return { gateKey, status: "unverified", failingCheckIds: [] };

  const worstById = new Map<string, DifferentialCheckStatus>();
  const duplicated = new Set<string>();
  for (const result of results) {
    const previous = worstById.get(result.checkId);
    if (previous !== undefined) duplicated.add(result.checkId);
    worstById.set(result.checkId, previous ? worseStatus(previous, result.status) : result.status);
  }

  const failed = [...worstById.entries()]
    .filter(([, status]) => status === "fail")
    .map(([checkId]) => checkId)
    .sort();
  if (failed.length > 0) return { gateKey, status: "fail", failingCheckIds: failed };

  const unknown = [...worstById.keys()].some((checkId) => !expected.includes(checkId));
  const unverified = [...worstById.values()].some((status) => status === "unverified");
  const missing = expected.some((checkId) => !worstById.has(checkId));
  // Two claims for one check are ambiguous even when both pass: a reader cannot tell which one they should trust.
  if (unknown || unverified || missing || duplicated.size > 0) {
    return { gateKey, status: "unverified", failingCheckIds: [] };
  }
  return { gateKey, status: "pass", failingCheckIds: [] };
}

const STATUS_SEVERITY: Record<DifferentialCheckStatus, number> = {
  fail: 3,
  unverified: 2,
  pass: 1,
};

function worseStatus(
  left: DifferentialCheckStatus,
  right: DifferentialCheckStatus,
): DifferentialCheckStatus {
  return STATUS_SEVERITY[right] > STATUS_SEVERITY[left] ? right : left;
}

/** Every check id that failed in the evidence, for a promotion refusal's `details`. */
export function differentialFailureCheckIds(evidence: DifferentialEvidence): string[] {
  const ids = new Set<string>();
  if (evidence.diff?.samples.some((sample) => sample.classification === "regression")) {
    for (const checkId of checksOf(DIFFERENTIAL_FAMILY_GATE.diff)) ids.add(checkId);
  }
  for (const results of [evidence.contracts, evidence.data, evidence.environment]) {
    if (!results) continue;
    for (const result of results) {
      if (result.status === "fail") ids.add(result.checkId);
    }
  }
  return [...ids].sort();
}

/** The gates that must actually run: required, and with no skip key proving them unaffected. */
export function executableGateKeys(plan: GatePlan): ReleaseGateKey[] {
  return plan.gates.filter((gate) => gate.required && !gate.skipKey).map((gate) => gate.gateKey);
}

// ---------------------------------------------------------------------------------------------------------------
// Storage boundary
// ---------------------------------------------------------------------------------------------------------------

function unreadable(detail: string): ContractError {
  // A stored differential that does not parse is a contract violation, not an outage: the row was written by this
  // module or edited. 503 would invite a retry of a request that can never succeed.
  return new ContractError("recorded differential evidence", [detail]);
}

function recordOf(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw unreadable(`${label} is not an object`);
  }
  return value as Record<string, unknown>;
}

function stringOf(
  data: Record<string, unknown>,
  key: string,
  label = key,
  maxLength: number = DIFFERENTIAL_LIMITS.label,
): string {
  const value = data[key];
  if (typeof value !== "string" || value.trim() === "") {
    throw unreadable(`${label} is not a non-empty string`);
  }
  if (value.length > maxLength) throw unreadable(`${label} is too long`);
  return value;
}

function nullableStringOf(data: Record<string, unknown>, key: string, label = key): string | null {
  const value = data[key];
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") throw unreadable(`${label} is not a string`);
  return value;
}

function integerOf(data: Record<string, unknown>, key: string, label = key): number {
  const value = data[key];
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw unreadable(`${label} is not a non-negative integer`);
  }
  return value;
}

function nullableIntegerOf(data: Record<string, unknown>, key: string, label = key): number | null {
  const value = data[key];
  if (value === null || value === undefined) return null;
  return integerOf(data, key, label);
}

function arrayOf(
  value: unknown,
  label: string,
  maxEntries: number = DIFFERENTIAL_LIMITS.samples,
): unknown[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw unreadable(`${label} is not a non-empty array`);
  }
  if (value.length > maxEntries) throw unreadable(`${label} carries too many entries`);
  return value;
}

function stringsOf(
  data: Record<string, unknown>,
  key: string,
  label = key,
  maxEntries: number = DIFFERENTIAL_LIMITS.subjects,
): string[] {
  const value = data[key];
  if (!Array.isArray(value)) throw unreadable(`${label} is not an array`);
  if (value.length > maxEntries) throw unreadable(`${label} carries too many entries`);
  return value.map((entry) => {
    if (typeof entry !== "string" || entry.trim() === "") {
      throw unreadable(`${label} contains a non-string`);
    }
    if (entry.length > DIFFERENTIAL_LIMITS.label) throw unreadable(`${label} entry is too long`);
    return entry;
  });
}

function memberOf<T extends string>(map: Readonly<Record<string, T>>, value: string): T | null {
  for (const key of Object.keys(map)) {
    if (key === value) return map[key] ?? null;
  }
  return null;
}

/**
 * Validate evidence a writer is about to persist (posted or produced by a runner).
 *
 * The reader is strict, so a writer that stored something the reader refuses would poison the release's history
 * (Evidence is append-only). This is the same validator in "derive" mode: an empty envelope is allowed (it means
 * "nothing reported"), counts are recomputed rather than trusted, and every structural rule the reader enforces
 * is enforced here too.
 */
export function validateDifferentialEvidence(value: unknown): DifferentialEvidence {
  if (value === null || value === undefined) return {};
  const data = recordOf(value, "differential");
  if (Object.keys(data).length === 0) return {};
  return readEvidence(data, "derive");
}

/**
 * Read the stored evidence back, strictly.
 *
 * This is the second half of the persistence guarantee ("no second store"): the same `platform.release.gate`
 * row carries the evidence, and a row whose evidence does not agree with itself - a count that does not match its
 * samples, a check reported twice, a family shaped like something else - is refused rather than echoed.
 */
export function parseStoredDifferential(value: unknown): DifferentialEvidence | null {
  if (value === null || value === undefined) return null;
  const data = recordOf(value, "differential");
  return readEvidence(data, "verify");
}

type CountsMode = "derive" | "verify";

function readEvidence(data: Record<string, unknown>, countsMode: CountsMode): DifferentialEvidence {
  const known = new Set(["diff", "contracts", "data", "environment"]);
  for (const key of Object.keys(data)) {
    if (!known.has(key)) throw unreadable(`differential carries unknown family ${key}`);
  }

  const evidence: {
    diff?: DiffSummary;
    contracts?: ContractResult[];
    data?: DataCheckResult[];
    environment?: ConformanceResult[];
  } = {};
  if (data.diff !== undefined) evidence.diff = readDiff(data.diff, countsMode);
  if (data.contracts !== undefined) evidence.contracts = readContractChecks(data.contracts);
  if (data.data !== undefined) evidence.data = readDataChecks(data.data);
  if (data.environment !== undefined) {
    evidence.environment = readConformanceChecks(data.environment);
  }
  if (isDifferentialEvidenceEmpty(evidence)) {
    throw unreadable("differential evidence carries no family");
  }
  return evidence;
}

function readDiff(value: unknown, countsMode: CountsMode): DiffSummary {
  const diff = recordOf(value, "diff");
  const samples = arrayOf(diff.samples, "diff.samples", DIFFERENTIAL_LIMITS.samples).map(
    (entry, index): DiffSample => {
      const sample = recordOf(entry, `diff.samples[${index}]`);
      const classification = memberOf(DIFF_CLASSIFICATIONS, stringOf(sample, "classification"));
      if (!classification) throw unreadable(`diff.samples[${index}] has an unknown classification`);
      const differences = Array.isArray(sample.differences)
        ? sample.differences
            .slice(0, DIFFERENTIAL_LIMITS.differences)
            .map((difference, differenceIndex): DiffDifference => {
              const entryDiff = recordOf(
                difference,
                `diff.samples[${index}].differences[${differenceIndex}]`,
              );
              const field = memberOf(DIFF_FIELDS, stringOf(entryDiff, "field"));
              if (!field) {
                throw unreadable(
                  `diff.samples[${index}].differences[${differenceIndex}] has an unknown field`,
                );
              }
              return {
                field,
                control: stringOf(entryDiff, "control", "control", DIFFERENTIAL_LIMITS.detail),
                candidate: stringOf(
                  entryDiff,
                  "candidate",
                  "candidate",
                  DIFFERENTIAL_LIMITS.detail,
                ),
              };
            })
        : (() => {
            throw unreadable(`diff.samples[${index}].differences is not an array`);
          })();

      if (sample.differences.length > DIFFERENTIAL_LIMITS.differences) {
        throw unreadable(`diff.samples[${index}] carries too many differences`);
      }
      const width = integerOf(sample, "width");
      if (width === 0) throw unreadable(`diff.samples[${index}].width must be positive`);
      return {
        tenantId: stringOf(sample, "tenantId", "tenantId", DIFFERENTIAL_LIMITS.label),
        route: stringOf(sample, "route", "route", DIFFERENTIAL_LIMITS.label),
        width,
        classification,
        differences,
      };
    },
  );

  const seen = new Set<string>();
  for (const sample of samples) {
    const key = `${sample.tenantId}|${sample.route}|${sample.width}`;
    if (seen.has(key)) throw unreadable(`diff repeats sample ${key}`);
    seen.add(key);
  }

  const summary: DiffSummary = {
    controlReleaseId: stringOf(diff, "controlReleaseId"),
    candidateReleaseId: stringOf(diff, "candidateReleaseId"),
    checksVersion: stringOf(diff, "checksVersion"),
    allowlistVersion: nullableStringOf(diff, "allowlistVersion"),
    allowlistExpiresAt: nullableStringOf(diff, "allowlistExpiresAt"),
    samples,
    counts: countDiffSamples(samples),
  };

  if (countsMode === "verify") {
    const counts = recordOf(diff.counts, "diff.counts");
    for (const classification of Object.keys(DIFF_CLASSIFICATIONS) as DiffClassification[]) {
      if (
        integerOf(counts, classification, `diff.counts.${classification}`) !==
        summary.counts[classification]
      ) {
        throw unreadable(`diff.counts.${classification} disagrees with its samples`);
      }
    }
  }
  return summary;
}

function readCheckBase(
  entry: unknown,
  label: string,
): { checkId: string; status: DifferentialCheckStatus; detail: string } {
  const result = recordOf(entry, label);
  const status = memberOf(CHECK_STATUSES, stringOf(result, "status", `${label}.status`));
  if (!status) throw unreadable(`${label}.status is not a known check status`);
  const detail = result.detail;
  if (detail === undefined) {
    if (status !== "pass") throw unreadable(`${label}.detail is missing for a non-passing check`);
  } else if (typeof detail !== "string") {
    throw unreadable(`${label}.detail is not a string`);
  } else if (detail.trim() === "" && status !== "pass") {
    throw unreadable(`${label}.detail is empty for a non-passing check`);
  } else if (detail.length > DIFFERENTIAL_LIMITS.detail) {
    throw unreadable(`${label}.detail is too long`);
  }
  return {
    checkId: stringOf(result, "checkId", "checkId", DIFFERENTIAL_LIMITS.checkId),
    status,
    detail: detail ?? "",
  };
}

function uniqueCheckIds(checks: readonly { checkId: string }[], label: string): void {
  const seen = new Set<string>();
  for (const check of checks) {
    if (seen.has(check.checkId)) throw unreadable(`${label} repeats check ${check.checkId}`);
    seen.add(check.checkId);
  }
}

function readContractChecks(value: unknown): ContractResult[] {
  const checks = arrayOf(value, "contracts").map((entry, index) => {
    const label = `contracts[${index}]`;
    const record = recordOf(entry, label);
    return {
      ...readCheckBase(entry, label),
      subjects: record.subjects === undefined ? [] : stringsOf(record, "subjects"),
    };
  });
  uniqueCheckIds(checks, "contracts");
  return checks;
}

function readDataChecks(value: unknown): DataCheckResult[] {
  const checks = arrayOf(value, "data").map((entry, index) => {
    const label = `data[${index}]`;
    const record = recordOf(entry, label);
    return {
      ...readCheckBase(entry, label),
      rowsBefore: nullableIntegerOf(record, "rowsBefore", `${label}.rowsBefore`),
      rowsAfter: nullableIntegerOf(record, "rowsAfter", `${label}.rowsAfter`),
    };
  });
  uniqueCheckIds(checks, "data");
  return checks;
}

function readConformanceChecks(value: unknown): ConformanceResult[] {
  const checks = arrayOf(value, "environment").map((entry, index) =>
    readCheckBase(entry, `environment[${index}]`),
  );
  uniqueCheckIds(checks, "environment");
  return checks;
}
