/**
 * The cart's payment guard, **beside the predicate it declares** (RFC-WORKFLOW-006 §7 step 1; backlog A5b part 2a).
 *
 * `commerce.payment.matches-checkout` is a server-side TypeScript predicate (`../capabilities.ts`), and the workflow grammar
 * cannot carry a predicate — only a JSONata expression. RFC-006 §D2 therefore lets the caller *declare* an equivalence and
 * mark it `unproven`; what the declaration reproduces and what it drops has to be written down where the predicate lives,
 * or the gap is discovered in production.
 *
 * This module is that place. It owns, in one value:
 *
 * 1. the **declaration** the translator ships (`expr`, `unproven`), moved here from a server test fixture so the
 *    expression and the predicate it claims to equal are one edit apart;
 * 2. a **verdict function** for the same declaration, for callers that cannot run JSONata (the vertical has no expression
 *    engine and must not grow one — `packages/server` owns the engine, `translate-parity.ts`);
 * 3. the **divergence classes**, named with their direction, so "known false negative" is a table a reviewer can check
 *    rather than a phrase;
 * 4. a **fixture corpus** — the recorded shapes the differential test runs both sides over.
 *
 * The chain that keeps the three honest:
 *
 * - `guard-equivalence.test.ts` (here): the real predicate vs `declaredCartGuardVerdict` over the corpus. A mismatch is
 *   only allowed when the case names a class, and the direction must be the one the table states.
 * - `cart-guard-expression.test.ts` (`packages/server/src/domains/workflows`): the shipped `expr`, evaluated by the
 *   runner's own JSONata compiler, vs the same corpus. So the expression and the verdict function cannot drift apart,
 *   and the parity harness in that package compares the declaration this module owns.
 *
 * This module deliberately imports nothing: `../capabilities` imports `./index`, so a static import of the predicate here
 * would close a cycle. The predicate is reached from the tests, which are allowed to import both.
 */

/** The guard name the cart state machine references. One spelling, used by the corpus, the tests and the declaration. */
export const CART_PAYMENT_GUARD_NAME = "commerce.payment.matches-checkout";

/**
 * Every class of input where the declared expression and the predicate **cannot** agree, with the direction it diverges
 * in and why.
 *
 * The direction is recorded per class because the two directions are different failures:
 *
 * - `false-negative` — the declaration **passes** where the predicate refuses. This is the dangerous one: it is a payment
 *   the shadow would wave through, and the RFC calls these "known false negatives".
 * - `stricter` — the declaration **refuses** where the predicate passes. Not a security hole, but a valid payment would
 *   be blocked by the document; the shadow reports it as a mismatch the declaration does not explain away.
 *
 * **Round 2 (P1-7) closed two holes rather than naming them**, because a class is only for what cannot be fixed in the
 * declaration:
 *
 * - a **string amount** (`checkoutAmount: "1000"` with `params.amount: "1000"`) used to pass the declaration and be refused
 *   by the predicate — an unnamed *false negative* in the dangerous direction, reachable because the engine merges
 *   transition params into context without validating them. The amount clause is now type-checked (`$type(…) = "number"`),
 *   so both sides refuse; the shapes are corpus cases (agreement), not a class;
 * - a **non-string currency/amount** used to make the shipped expression *throw* (`$uppercase` of a non-string, then `and`
 *   on a non-boolean) — which in the runner fails the run closed, a different operational signature from a refusal. The
 *   expression is now total: it answers a boolean for every shape the engine can hand it, and `non-string-stored-currency`
 *   is what remains (the predicate ignores a non-string stored currency, the declaration refuses it).
 */
export const CART_GUARD_DIVERGENCE_CLASSES = {
  "malformed-checkout-snapshot": {
    direction: "false-negative",
    why: "`readCheckoutSnapshot` runs a strict Zod parse; JSONata cannot, so a malformed snapshot passes if the flat fields agree",
  },
  "unsafe-integer-amount": {
    direction: "false-negative",
    why: "`Number.isSafeInteger` has no JSONata equivalent here; an unsafe amount still compares equal in JSONata",
  },
  "snapshot-totals-precedence": {
    direction: "false-negative",
    why: "the predicate prefers the snapshot's total over `checkoutAmount`; the declaration reads the flat fields only",
  },
  "invalid-stored-currency": {
    direction: "false-negative",
    why: "an unrecognised stored currency makes the predicate refuse; the declaration compares the strings and passes",
  },
  "currency-normalisation": {
    direction: "stricter",
    why: "`normalizeCurrency` trims and validates ISO-4217; `$uppercase` does neither, so a padded stored code refuses here",
  },
  "non-string-stored-currency": {
    direction: "stricter",
    why: 'a stored currency that is not a string is ignored by the predicate (`typeof === "string"`) and refused by the declaration\'s type check — the expression no longer throws on it',
  },
} as const satisfies Record<string, { direction: "false-negative" | "stricter"; why: string }>;

export type CartGuardDivergenceClass = keyof typeof CART_GUARD_DIVERGENCE_CLASSES;

/**
 * The classes the RFC means by "known false negatives": every class whose declared side is the permissive one.
 *
 * Derived from {@link CART_GUARD_DIVERGENCE_CLASSES} rather than restated, so a class cannot be added to one list and
 * forgotten in the other.
 */
export const CART_GUARD_DROPPED_CLASSES: readonly CartGuardDivergenceClass[] = (
  Object.keys(CART_GUARD_DIVERGENCE_CLASSES) as CartGuardDivergenceClass[]
).filter((name) => CART_GUARD_DIVERGENCE_CLASSES[name].direction === "false-negative");

/**
 * The declaration the translator ships for the cart's payment guard.
 *
 * `expr` is the exact string the parity and execution tests already pin: it reads the guard's materialised params from
 * `facts.guard_awaiting_payment` and the instance context from `input.context`, both of which are the translated
 * document's own scope (`translate.ts`, §3.1). `unproven` stays true: this module *documents* the gap, it does not close
 * it — closing it needs cross-field conditions in the grammar (§8 of the RFC).
 */
export const CART_GUARD_EQUIVALENCE = {
  guard: CART_PAYMENT_GUARD_NAME,
  unproven: true,
  expr: [
    "($p := facts.guard_awaiting_payment;",
    " $c := input.context;",
    " $boolean(",
    "   ($not($exists($c.checkoutAmount)) or",
    '     ($type($c.checkoutAmount) = "number" and $c.checkoutAmount = $p.amount)) and',
    "   ($not($exists($c.checkoutCurrency)) or",
    '     ($type($c.checkoutCurrency) = "string" and $type($p.currency) = "string" and',
    "       $uppercase($c.checkoutCurrency) = $uppercase($p.currency)))",
    " ))",
  ].join(" "),
} as const;

/**
 * The verdict the declaration reaches, in TypeScript — the same rules `expr` states, for a caller with no JSONata.
 *
 * Kept deliberately literal (two `$exists` defaults, two `$type` checks, two `$uppercase` comparisons, in the expression's
 * order) so that reading it beside `expr` is a line-by-line comparison; `packages/server` proves the two agree by
 * evaluating `expr` over the corpus. Do not "improve" this to match the predicate — that would be the silent rewrite
 * RFC-006 §D2 forbids.
 *
 * The type checks are part of the declaration, not a defensive extra (round 2, P1-7): without them a string amount was a
 * false negative and a non-string currency made the expression throw.
 */
export function declaredCartGuardVerdict(
  context: Record<string, unknown>,
  params: Record<string, unknown>,
): boolean {
  const amountAgrees =
    context.checkoutAmount === undefined ||
    (typeof context.checkoutAmount === "number" && context.checkoutAmount === params.amount);
  const currencyAgrees =
    context.checkoutCurrency === undefined ||
    (typeof context.checkoutCurrency === "string" &&
      typeof params.currency === "string" &&
      context.checkoutCurrency.toUpperCase() === params.currency.toUpperCase());
  return amountAgrees && currencyAgrees;
}

/** One recorded input, and — when the classes diverge — which named class this case belongs to. */
export interface CartGuardCase {
  /** What the case is for, in the words a reviewer reading a failure would want. */
  name: string;
  /** The instance context (`input.context` in the translated document's scope). */
  context: Record<string, unknown>;
  /** The guard's materialised params (`facts.guard_awaiting_payment`). */
  params: Record<string, unknown>;
  /**
   * Set when this case is a known divergence. The differential test then requires the direction to be the one
   * {@link CART_GUARD_DIVERGENCE_CLASSES} states for that class.
   */
  knownDivergence?: CartGuardDivergenceClass;
}

const snapshot = (overrides: Record<string, unknown> = {}) => ({
  schemaVersion: 1,
  currency: "CAD",
  minorUnitExponent: 2,
  totalMinor: 2500,
  lines: [],
  capturedAt: "2026-12-08T12:00:00.000Z",
  ...overrides,
});

/**
 * The recorded corpus the differential test runs.
 *
 * The agreeing cases cover the common production shapes (a reserved snapshot **and** the flat fields the checkout writes
 * beside it; neither present); the divergence cases cover every class in {@link CART_GUARD_DIVERGENCE_CLASSES} at least
 * once, which the test checks so the table cannot quietly outlive its evidence.
 */
export const CART_GUARD_CORPUS: readonly CartGuardCase[] = [
  {
    name: "snapshot reserved with its flat fields, provider amount and currency agree",
    context: { checkoutSnapshot: snapshot(), checkoutAmount: 2500, checkoutCurrency: "CAD" },
    params: { amount: 2500, currency: "cad" },
  },
  {
    name: "snapshot reserved with its flat fields, provider amount differs",
    context: { checkoutSnapshot: snapshot(), checkoutAmount: 2500, checkoutCurrency: "CAD" },
    params: { amount: 2499, currency: "cad" },
  },
  {
    name: "snapshot reserved with its flat fields, provider currency differs",
    context: { checkoutSnapshot: snapshot(), checkoutAmount: 2500, checkoutCurrency: "CAD" },
    params: { amount: 2500, currency: "usd" },
  },
  {
    name: "flat legacy fields, lowercase stored currency agrees with an uppercase provider code",
    context: { checkoutAmount: 1000, checkoutCurrency: "cad" },
    params: { amount: 1000, currency: "CAD" },
  },
  {
    name: "flat legacy fields, amount differs",
    context: { checkoutAmount: 1000, checkoutCurrency: "CAD" },
    params: { amount: 1001, currency: "CAD" },
  },
  {
    name: "no reservation at all: nothing to match, so both sides pass",
    context: {},
    params: { amount: 1000, currency: "CAD" },
  },
  {
    name: "only the flat amount is recorded; the provider currency is ignored",
    context: { checkoutAmount: 1000 },
    params: { amount: 1000, currency: "USD" },
  },
  {
    name: "provider amount arrives as a string",
    context: { checkoutSnapshot: snapshot(), checkoutAmount: 2500, checkoutCurrency: "CAD" },
    params: { amount: "2500", currency: "cad" },
  },
  {
    name: "snapshot total and flat amount agree at a different price",
    context: { checkoutSnapshot: snapshot({ totalMinor: 900 }), checkoutAmount: 900 },
    params: { amount: 900, currency: "cad" },
  },
  {
    name: "malformed snapshot (missing schemaVersion) with matching flat fields",
    context: {
      checkoutSnapshot: { currency: "CAD", minorUnitExponent: 2, totalMinor: 2500, lines: [] },
      checkoutAmount: 2500,
      checkoutCurrency: "CAD",
    },
    params: { amount: 2500, currency: "CAD" },
    knownDivergence: "malformed-checkout-snapshot",
  },
  {
    name: "malformed snapshot (an extra field, refused by the strict parser) with matching flat fields",
    context: {
      checkoutSnapshot: snapshot({ unexpected: true }),
      checkoutAmount: 2500,
      checkoutCurrency: "CAD",
    },
    params: { amount: 2500, currency: "CAD" },
    knownDivergence: "malformed-checkout-snapshot",
  },
  {
    name: "snapshot recorded as null with matching flat fields",
    context: { checkoutSnapshot: null, checkoutAmount: 2500, checkoutCurrency: "CAD" },
    params: { amount: 2500, currency: "CAD" },
    knownDivergence: "malformed-checkout-snapshot",
  },
  {
    name: "unsafe-integer amount that JSONata compares as equal",
    context: { checkoutSnapshot: snapshot({ totalMinor: Number.MAX_SAFE_INTEGER + 2 }) },
    params: { amount: Number.MAX_SAFE_INTEGER + 2, currency: "cad" },
    knownDivergence: "unsafe-integer-amount",
  },
  {
    name: "snapshot total takes precedence over a stale flat amount",
    context: { checkoutSnapshot: snapshot({ totalMinor: 2500 }), checkoutAmount: 1000 },
    params: { amount: 1000, currency: "cad" },
    knownDivergence: "snapshot-totals-precedence",
  },
  {
    name: "stored currency needs trimming before it is an ISO code",
    context: { checkoutAmount: 1000, checkoutCurrency: " usd " },
    params: { amount: 1000, currency: "usd" },
    knownDivergence: "currency-normalisation",
  },
  {
    name: "stored currency is not an ISO-4217 code, so the predicate refuses the payment",
    context: { checkoutAmount: 1000, checkoutCurrency: "ZZZ" },
    params: { amount: 1000, currency: "ZZZ" },
    knownDivergence: "invalid-stored-currency",
  },
  {
    name: "stored currency is not a string: the predicate ignores it, the declaration refuses the transition",
    context: { checkoutAmount: 1000, checkoutCurrency: 124 },
    params: { amount: 1000, currency: "CAD" },
    knownDivergence: "non-string-stored-currency",
  },
  {
    // P1-7's closed hole, kept as a regression lock: a **string** amount used to pass the declaration and be refused by the
    // predicate (an unnamed false negative — the dangerous direction). The type check makes both refuse; a change that
    // drops `$type(…) = "number"` fails this case.
    name: "amount arrives as a string on both sides: both refuse (the typed check closed the false negative)",
    context: { checkoutAmount: "1000", checkoutCurrency: "CAD" },
    params: { amount: "1000", currency: "CAD" },
  },
  {
    name: "provider currency is not a string: both refuse",
    context: { checkoutAmount: 1000, checkoutCurrency: "CAD" },
    params: { amount: 1000, currency: 5 },
  },
];

/**
 * What a comparison of the two verdicts over one case is: agreement, or a divergence attributable to a named class in the
 * direction that class states.
 *
 * The type is the contract the two differential tests share — "a mismatch without a class, or in the wrong direction, is a
 * failure" is stated here rather than re-derived by each test's assertions.
 */
export type CartGuardDivergence =
  | { kind: "agree"; verdict: boolean }
  | {
      kind: "known-divergence";
      class: CartGuardDivergenceClass;
      direction: "false-negative" | "stricter";
    }
  | { kind: "unexpected"; declared: boolean; predicate: boolean };

export function classifyCartGuardCase(
  testCase: CartGuardCase,
  declared: boolean,
  predicate: boolean,
): CartGuardDivergence {
  if (declared === predicate) return { kind: "agree", verdict: declared };
  const named = testCase.knownDivergence;
  if (!named) return { kind: "unexpected", declared, predicate };
  const expected = CART_GUARD_DIVERGENCE_CLASSES[named];
  const direction = declared && !predicate ? "false-negative" : "stricter";
  // A case that names a class but diverges the other way is still a surprise — the class table is the claim being tested.
  if (direction !== expected.direction) return { kind: "unexpected", declared, predicate };
  return { kind: "known-divergence", class: named, direction };
}
