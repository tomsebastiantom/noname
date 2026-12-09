import { CART_GUARD_EQUIVALENCE } from "@noname/verticals/commerce/aggregate-types";
import type { GuardTranslation } from "./domains/workflows/translate";

/**
 * The vertical's **declared guard equivalences**, bound to the translator's input shape — composition, which is why it
 * lives at the composition root, beside `bootstrap.ts` rather than in either domain.
 *
 * The declaration itself is owned by the vertical (`@noname/verticals/commerce/aggregate-types/guard-equivalence`, RFC-WORKFLOW-006
 * §7 step 1): the expression, the divergence classes and the corpus all live beside the predicate, and the vertical's
 * differential test proves the declaration against that predicate. This module adds nothing but the binding:
 *
 * - a **domain** may not import a vertical at runtime (verticals are contributed by the composition root — `bootstrap.ts`
 *   passes `deps.commerce`), so the mapping cannot live in `domains/workflows`;
 * - the translator's `GuardTranslation` is this package's type, so the vertical cannot state it either.
 *
 * One binding, three readers: the backfill dry run (`scripts/plan-aggregate-backfill.mts`), the cutover composition (L30
 * publishes these documents through the lifecycle), and the translator test suites, which re-export this value from
 * `domains/workflows/translate-test-helpers.ts` so a fixture cannot drift from what production would pass.
 */
export const COMMERCE_GUARD_TRANSLATIONS: readonly GuardTranslation[] = [
  {
    guard: CART_GUARD_EQUIVALENCE.guard,
    kind: "expression",
    // Still `unproven`: the declaration is measured, not closed. The named classes in the vertical are what it drops
    // (RFC-006 §D2), and `cart-guard-expression.test.ts` evaluates this exact string against them.
    unproven: CART_GUARD_EQUIVALENCE.unproven,
    expr: CART_GUARD_EQUIVALENCE.expr,
  },
];
