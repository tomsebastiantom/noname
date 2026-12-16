import { CART_GUARD_EQUIVALENCE } from "@noname/verticals/commerce/aggregate-types";
import { COMMERCE_GUARD_TRANSLATIONS as BOUND_COMMERCE_GUARDS } from "../../guard-translations";
import type { GuardTranslation } from "./compile";
import type { WorkflowDocument } from "./document";
import type { WorkflowDocumentRow } from "./ports";

/**
 * Fixtures shared by the translator's tests (`translate.test.ts` keeps its own small runtime; the two suites that
 * exercise the **seeded** commerce runtime share this catalog and the definition-row helper).
 *
 * Naming follows the repo's `test-helpers.ts` convention (`domains/documents/test-helpers.ts`,
 * `domains/preview/test-helpers.ts`); this module is never imported by production code and is not exported from the
 * domain barrel.
 */

/**
 * The declared equivalence for the one guard the seeded cart aggregate uses.
 *
 * **It is not declared here any more.** Since L29 (RFC-WORKFLOW-006 §7 step 1) the declaration lives beside the predicate
 * it claims to equal, in `packages/verticals/src/commerce/aggregate-types/guard-equivalence.ts`, with:
 *
 * - the divergence classes **named with their direction** (`CART_GUARD_DIVERGENCE_CLASSES`): the permissive ones are the
 *   RFC's "known false negatives" (`CART_GUARD_DROPPED_CLASSES`) — a malformed snapshot, an unsafe amount, the snapshot's
 *   total losing to a stale flat amount, an unrecognised stored currency; the one approximation that goes the other way is
 *   the currency trim (`stricter`);
 * - a **recorded corpus** (`CART_GUARD_CORPUS`) and the verdict function `declaredCartGuardVerdict`;
 * - the differential test that runs the real predicate against the declaration
 *   (`guard-equivalence.test.ts` in the vertical).
 *
 * What stays here is only the **adapter** between that value and the translator's `GuardTranslation` input — this package
 * may not import a vertical from production code, and a test fixture is the right place for the mapping. The adapter itself
 * is the **same value production uses** (`src/guard-translations.ts`, the composition binding), re-exported rather than
 * rebuilt: a test that passed a different translation would prove nothing about the shipped one.
 *
 * **The boundary this harness is honest about.** The parity harness (`translate-parity.ts`) compares the document against
 * the *declaration*: `checkExpr === declaration.expr`. It cannot compare the declaration against the predicate, because
 * the predicate is a vertical predicate and this package's parity read is the document. That equality is proved twice,
 * outside the harness: by the vertical's differential test (predicate vs declaration) and by
 * `cart-guard-expression.test.ts` in this directory (the shipped `expr`, evaluated by the runner's own JSONata compiler,
 * vs the same corpus). So the harness's claim is exactly "the document carries the declaration", and no more.
 */
export const CART_GUARD_EXPR = CART_GUARD_EQUIVALENCE.expr;

/** The `TranslateOptions.guards` a seeded-aggregate translation needs. The composition binding, re-exported. */
export const COMMERCE_GUARD_TRANSLATIONS: readonly GuardTranslation[] = BOUND_COMMERCE_GUARDS;

/** A published `workflow_documents` row for a compiled document, as the runner needs it. */
export function workflowDefinitionRow(
  document: WorkflowDocument,
  options: { version?: number } = {},
): WorkflowDocumentRow {
  const version = options.version ?? 1;
  return {
    id: "11111111-1111-4111-8111-111111111111",
    orgId: "org-1",
    workflowId: "22222222-2222-4222-8222-222222222222",
    name: document.name,
    version,
    status: "published",
    document,
    createdBy: "rfC-006-translator",
    createdAt: new Date("2026-12-08T12:00:00.000Z"),
    publishedAt: new Date("2026-12-08T12:00:00.000Z"),
    source: null,
  };
}

/** The aggregate-transition input a caller passes to a translated document, for the seeded-aggregate fixtures. */
export const COMMERCE_TRANSITION_INPUT = {
  context: { checkoutAmount: 1000, checkoutCurrency: "CAD" },
  params: { amount: 1000, currency: "CAD" },
};
