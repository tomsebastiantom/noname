import { createHash } from "node:crypto";

/**
 * The diff a person reads before applying an agent-authored change (F1).
 *
 * Structural, bounded and deterministic: the same payload and base always produce the same entries, which is what
 * makes a review reproducible and lets the reviewer's client sort or filter without a second server pass. The hash
 * is over the **same canonical form** used for `baseHash`, so "did the live target change since the proposal?" is
 * one string comparison rather than a deep equal.
 */
export interface AgentDraftDiffEntry {
  /** JSON-path-shaped location, e.g. `$.elements.root.props.title` or `$.states.idle.on.start`. */
  path: string;
  change: "added" | "removed" | "changed";
  before: unknown;
  after: unknown;
}

export interface AgentDraftDiff {
  hasBase: boolean;
  baseHash: string | null;
  currentHash: string | null;
  drifted: boolean;
  entries: AgentDraftDiffEntry[];
  truncated: boolean;
}

/** A cap on rendered entries: the payload is complete, only the review list is bounded. */
export const AGENT_DRAFT_DIFF_CAP = 200;

/** Depth guard: a maliciously deep payload must not turn review into a stack overflow. */
const MAX_DEPTH = 24;

export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value, 0));
}

function canonicalize(value: unknown, depth: number): unknown {
  if (depth > MAX_DEPTH) return "[depth-limit]";
  if (Array.isArray(value)) return value.map((entry) => canonicalize(entry, depth + 1));
  if (value && typeof value === "object") {
    const row = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(row).sort()) out[key] = canonicalize(row[key], depth + 1);
    return out;
  }
  // `undefined` is not JSON; a draft payload that contains it is treated as absent, exactly as serialization does.
  return value === undefined ? null : value;
}

export function hashAgentDraftValue(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function valuesEqual(a: unknown, b: unknown): boolean {
  return canonicalJson(a) === canonicalJson(b);
}

/**
 * Compare two JSON values and list what changed.
 *
 * Objects recurse per key; arrays recurse per index so a one-field edit in a block list is one entry, not "the
 * whole list changed". A value that appears or disappears is `added`/`removed`; a primitive or type change is
 * `changed`.
 */
export function diffAgentDraftValues(
  before: unknown,
  after: unknown,
  cap: number = AGENT_DRAFT_DIFF_CAP,
): { entries: AgentDraftDiffEntry[]; truncated: boolean } {
  const entries: AgentDraftDiffEntry[] = [];
  let truncated = false;

  const push = (entry: AgentDraftDiffEntry): void => {
    if (entries.length >= cap) {
      truncated = true;
      return;
    }
    entries.push(entry);
  };

  const walk = (left: unknown, right: unknown, path: string, depth: number): void => {
    if (truncated) return;
    if (valuesEqual(left, right)) return;
    if (depth > MAX_DEPTH) {
      push({ path, change: "changed", before: left, after: right });
      return;
    }

    if (isPlainObject(left) && isPlainObject(right)) {
      const keys = [...new Set([...Object.keys(left), ...Object.keys(right)])].sort();
      for (const key of keys) {
        const childPath = `${path}.${key}`;
        const inLeft = Object.hasOwn(left, key);
        const inRight = Object.hasOwn(right, key);
        if (!inLeft) {
          push({ path: childPath, change: "added", before: null, after: right[key] });
        } else if (!inRight) {
          push({ path: childPath, change: "removed", before: left[key], after: null });
        } else {
          walk(left[key], right[key], childPath, depth + 1);
        }
      }
      return;
    }

    if (Array.isArray(left) && Array.isArray(right)) {
      const length = Math.max(left.length, right.length);
      for (let index = 0; index < length; index += 1) {
        const childPath = `${path}[${index}]`;
        if (index >= left.length) {
          push({ path: childPath, change: "added", before: null, after: right[index] });
        } else if (index >= right.length) {
          push({ path: childPath, change: "removed", before: left[index], after: null });
        } else {
          walk(left[index], right[index], childPath, depth + 1);
        }
      }
      return;
    }

    push({ path, change: "changed", before: left, after: right });
  };

  walk(before, after, "$", 0);
  return { entries, truncated };
}

/**
 * The review payload: what the draft would change, whether the live target moved under it, and both hashes.
 *
 * `drifted` is computed against the hash stored on the draft. A draft reviewed immediately after proposal is never
 * drifted; a draft whose target was edited in the meantime is, and apply refuses it unless forced.
 */
export function buildAgentDraftDiff(input: {
  base: unknown | null;
  proposed: unknown;
  baseHash: string | null;
  cap?: number;
}): AgentDraftDiff {
  const base = input.base ?? null;
  const currentHash =
    input.base === null || input.base === undefined ? null : hashAgentDraftValue(base);
  const diff = diffAgentDraftValues(base ?? {}, input.proposed ?? {}, input.cap);

  return {
    hasBase: currentHash !== null,
    baseHash: input.baseHash,
    currentHash,
    // A create (no stored hash) whose target now exists is drift too: someone else created it first.
    drifted: currentHash !== input.baseHash,
    entries: diff.entries,
    truncated: diff.truncated,
  };
}
