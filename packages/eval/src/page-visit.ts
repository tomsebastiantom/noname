/**
 * The page-visit prose contract, shared by the browser observer (L2) and the tier-2 checks (L1).
 *
 * The observer reports a navigation failure as data (`PageVisit.navigationError`) *and* as a readable sentence
 * in `PageVisit.sample`. The checks accept the sentence from an observer that predates the field, so both sides
 * have to spell the prefix the same way: keeping it in one module means editing one side cannot silently stop
 * the fallback from matching. It deliberately lives outside `observers/` so the checks do not depend on the
 * browser runtime.
 */
export const NAVIGATION_FAILED_PREFIX = "navigation failed:";
