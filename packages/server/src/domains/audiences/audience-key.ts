/**
 * The audience key contract, in one place: definition creation and every caller that accepts an
 * audience key (including the admin preview query param) validate with this exact rule.
 */
export const AUDIENCE_KEY_PATTERN = /^[a-z][a-z0-9_-]{1,63}$/;

export function isAudienceKey(value: unknown): value is string {
  return typeof value === "string" && AUDIENCE_KEY_PATTERN.test(value);
}
