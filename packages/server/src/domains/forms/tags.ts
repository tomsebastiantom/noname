import { normalizeSubmissionTag, SUBMISSION_TAGS_MAX } from "@noname/contracts";
import { ValidationError } from "../../kernel/errors/domain-error";

/**
 * Submission tags (RFC-FORM-003 §6 "add tag", §12 Q4).
 *
 * A tag is operator vocabulary on one row — "vip", "follow-up", "q4-2026" — so the value is **canonicalised in one
 * place**: lowercase, whitespace to `-`, a leading `#` dropped, sorted. The same function runs in the browser for the
 * panel's preview (`normalizeSubmissionTag` is exported by the contract), and this module is the authority the write
 * path uses, so `VIP` and `vip` can never become two labels.
 *
 * The bound is per row **and** per call (`SUBMISSION_TAGS_MAX`): a tag list is rendered next to every submission, and
 * a row with 400 labels would make the list unreadable long before it made the database unhappy.
 */

export interface NormalizedTags {
  /** Canonical, deduplicated, sorted. What gets stored. */
  tags: string[];
  /** The inputs that cannot be a tag, verbatim — the caller refuses them by name. */
  invalid: string[];
}

/** Canonicalise a tag list. Reports the impossible inputs instead of dropping them (a silent drop is a lost label). */
export function normalizeTags(values: readonly string[]): NormalizedTags {
  const tags = new Set<string>();
  const invalid: string[] = [];
  for (const value of values) {
    const normalized = normalizeSubmissionTag(value);
    if (normalized === null) {
      invalid.push(value);
      continue;
    }
    tags.add(normalized);
  }
  return { tags: [...tags].sort(), invalid };
}

/**
 * Canonicalise a tag list for a write, or throw a named 400.
 *
 * Refused rather than trimmed: a tag the operator cannot express ("q4/2026" — `/` is not a tag character) must say so,
 * because the alternative is a label that silently never appears on the row it was meant for.
 */
export function requireTags(values: readonly string[]): string[] {
  const { tags, invalid } = normalizeTags(values);
  if (invalid.length > 0) {
    throw new ValidationError(
      "tags",
      `not a tag: ${invalid
        .map((value) => `'${value}'`)
        .join(
          ", ",
        )} — use lowercase letters, digits and . _ - (whitespace becomes -), at most 40 characters`,
    );
  }
  if (tags.length === 0) {
    throw new ValidationError("tags", "a tag operation needs at least one tag");
  }
  if (tags.length > SUBMISSION_TAGS_MAX) {
    throw new ValidationError(
      "tags",
      `a bulk call may apply at most ${SUBMISSION_TAGS_MAX} tags — narrow the selection of labels`,
    );
  }
  return tags;
}

/** Would adding these tags take the row past the per-row bound? Named so the refusal can say which bound. */
export function tagsOverflow(existing: readonly string[], adding: readonly string[]): boolean {
  const merged = new Set([...existing, ...adding]);
  return merged.size > SUBMISSION_TAGS_MAX;
}
