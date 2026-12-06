import {
  type FormSubmissionBulkActionDto,
  normalizeSubmissionTag,
  SUBMISSION_TAGS_MAX,
} from "@noname/contracts";

/**
 * The bulk bar's label input (RFC-FORM-003 §6 "add tag").
 *
 * One parse, one normalisation — `normalizeSubmissionTag` from the contract, the same function the server applies —
 * so the chips an operator sees are the labels that get stored, and a value the server would refuse is refused here
 * with the same words. Splitting on commas **and** whitespace is deliberate: "vip, follow-up" and "vip follow-up" are
 * the two things an operator types, and `vip-follow-up` (one tag) is what they get by mistake otherwise.
 */
export interface ParsedTagInput {
  /** Canonical, deduplicated, in the order they were typed. */
  tags: string[];
  /** The inputs that cannot be a tag, verbatim. */
  invalid: string[];
  /** True when the list is longer than one call may apply. */
  tooMany: boolean;
}

export function parseTagInput(value: string): ParsedTagInput {
  const parts = value
    .split(/[,\s]+/)
    .map((part) => part.trim())
    .filter(Boolean);
  const tags: string[] = [];
  const invalid: string[] = [];
  for (const part of parts) {
    const normalized = normalizeSubmissionTag(part);
    if (normalized === null) {
      invalid.push(part);
      continue;
    }
    if (!tags.includes(normalized)) tags.push(normalized);
  }
  return { tags, invalid, tooMany: tags.length > SUBMISSION_TAGS_MAX };
}

/** What the bulk bar says after a call, per action — one vocabulary for the response and the button. */
export function bulkOutcomeLabel(action: FormSubmissionBulkActionDto, changed: number): string {
  switch (action) {
    case "delete":
      return `${changed} deleted`;
    case "spam":
      return `${changed} marked spam`;
    case "archive":
      return `${changed} archived`;
    case "tag":
      return `${changed} tagged`;
    case "untag":
      return `${changed} untagged`;
    default:
      return `${changed} changed`;
  }
}
