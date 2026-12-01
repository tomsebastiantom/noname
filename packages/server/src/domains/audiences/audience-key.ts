/**
 * The audience key contract, in one place: definition creation and every caller that accepts an
 * audience key (including the admin preview query param) validate with this exact rule.
 *
 * The rule itself lives in `@noname/contracts` — the wire schema validates the same key, and it must not be able to drift from
 * the domain's check (CON-03).
 */
import { AUDIENCE_KEY_PATTERN } from "@noname/contracts";

export { AUDIENCE_KEY_PATTERN };

export function isAudienceKey(value: unknown): value is string {
  return typeof value === "string" && AUDIENCE_KEY_PATTERN.test(value);
}
