import type { WorkflowDocument } from "./document";
import type { WorkflowDefinitionRow } from "./ports";
import type { GuardTranslation } from "./translate";

/**
 * Fixtures shared by the translator's tests (`translate.test.ts` keeps its own small machines; the two suites that
 * exercise the **seeded** commerce machines share this catalog and the definition-row helper).
 *
 * Naming follows the repo's `test-helpers.ts` convention (`domains/documents/test-helpers.ts`,
 * `domains/preview/test-helpers.ts`); this module is never imported by production code and is not exported from the
 * domain barrel.
 */

/**
 * The declared equivalence for the one guard the seeded cart machine uses.
 *
 * `commerce.payment.matches-checkout` (verticals/commerce/capabilities.ts) is a server-side predicate, so the workflow
 * grammar cannot carry it: the caller declares an equivalence and marks it `unproven`. What the declared expression
 * reproduces, and what it **drops**, stated so the gap is not discovered later:
 *
 * | predicate class | declared equivalence | why |
 * |---|---|---|
 * | amount/currency equal to the reserved checkout | yes (`=$` + `$uppercase`) | the common case |
 * | currency normalisation (`normalizeCurrency`) | approximated (`$uppercase`) | the real normaliser also trims and validates an ISO code against a table |
 * | **unparsable `checkoutSnapshot` → reject** | **dropped** | JSONata cannot reproduce the Zod parse; a malformed snapshot would pass if the flat fields agree |
 * | **non-safe-integer amount → reject** | **dropped** | `Number.isSafeInteger` has no JSONata equivalent here |
 * | snapshot totals take precedence over flat fields | **dropped** | the equivalence reads the flat fields only |
 *
 * Those classes are exactly why the declaration is `unproven: true` and why RFC-006 §7 step 1 hands the real
 * equivalence to `verticals/commerce` (which can also test it against the predicate), rather than shipping this string
 * as the definition of the guard.
 */
export const CART_GUARD_EXPR = [
  "($p := facts.guard_awaiting_payment;",
  " $c := input.context;",
  " $boolean(",
  "   ($not($exists($c.checkoutAmount)) or $c.checkoutAmount = $p.amount) and",
  "   ($not($exists($c.checkoutCurrency)) or",
  "     $uppercase($c.checkoutCurrency) = $uppercase($p.currency))",
  " ))",
].join(" ");

/** The `TranslateOptions.guards` a seeded-machine translation needs. */
export const COMMERCE_GUARD_TRANSLATIONS: readonly GuardTranslation[] = [
  {
    guard: "commerce.payment.matches-checkout",
    kind: "expression",
    unproven: true,
    expr: CART_GUARD_EXPR,
  },
];

/** A published `workflow_definitions` row for a translated document, as the runner needs it. */
export function workflowDefinitionRow(
  document: WorkflowDocument,
  options: { version?: number } = {},
): WorkflowDefinitionRow {
  const version = options.version ?? 1;
  return {
    id: "11111111-1111-4111-8111-111111111111",
    orgId: "org-1",
    name: document.name,
    version,
    status: "published",
    document,
    createdBy: "rfC-006-translator",
    createdAt: new Date("2026-12-08T12:00:00.000Z"),
    publishedAt: new Date("2026-12-08T12:00:00.000Z"),
  };
}

/** The machine-transition input a caller passes to a translated document, for the seeded-machine fixtures. */
export const COMMERCE_TRANSITION_INPUT = {
  context: { checkoutAmount: 1000, checkoutCurrency: "CAD" },
  params: { amount: 1000, currency: "CAD" },
};
