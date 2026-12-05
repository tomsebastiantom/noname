import type { FormDefinition, FormPaymentAnswer } from "@noname/documents";
import {
  ConflictError,
  DomainError,
  ServiceUnavailableError,
} from "../../kernel/errors/domain-error";
import { noteSwallowed } from "../../platform/swallowed";
import type { FormSubmissionsRepository, SubmissionDTO, SubmissionPayment } from "./ports";

/**
 * Money in a form without a second gateway (RFC-FORM-003 §3.3 / D2).
 *
 * The form system owns **no** part of the payment: it creates a `commerce.checkout` session through a port, stores
 * the reference it got back, and lets the provider's webhook settle the row. That is the whole design, and it is
 * what keeps one idempotency story, one refund surface and one compliance review in the repo.
 *
 * Two rules are enforced here rather than documented:
 *
 * - **The amount is computed from the frozen form version**, never from a request body. A form whose price came
 *   from the payload would let a stranger decide what to pay.
 * - **No card data exists in this domain.** The reference is `{provider, checkoutId, amountMinor, currency, state}`;
 *   there is no field for a card number and no proxy that would accept one.
 */

export interface CheckoutSessionInput {
  orgId: string;
  formId: string;
  formVersion: number;
  submissionId: string;
  /** Minor units, computed by `priceOf` from the frozen contract. */
  amountMinor: number;
  currency: string;
  /** Where the provider sends the visitor once it is done. */
  successUrl?: string;
  cancelUrl?: string;
  idempotencyKey: string;
}

export interface CheckoutSession {
  provider: string;
  checkoutId: string;
  redirectUrl: string;
}

/**
 * The checkout port. Implemented in the composition root by `commerce.checkout`'s server-side session creator; this
 * domain never imports commerce's service (the dependency would be a layering break, and L2's read-port rule is the
 * same one).
 */
export interface FormCheckoutPort {
  /** Is this tenant able to take money at all? The publish gate asks before a paid form goes live. */
  available(orgId: string): Promise<boolean>;
  createSession(input: CheckoutSessionInput): Promise<CheckoutSession>;
}

export interface FormPaymentsService {
  /** The amount and currency the frozen contract charges, or null when the form has no payment field. */
  priceOf(definition: FormDefinition): { amountMinor: number; currency: string } | null;
  /** Creates the checkout for a row that already exists, and records the reference on it. */
  createForSubmission(input: {
    orgId: string;
    formId: string;
    formVersion: number;
    submissionId: string;
    definition: FormDefinition;
    idempotencyKey: string;
    successUrl?: string;
    cancelUrl?: string;
  }): Promise<{ payment: SubmissionPayment; redirectUrl: string } | null>;
  /**
   * The settlement subscriber's entry point. Idempotent: a replayed webhook returns the row unchanged, and a
   * mismatch (amount, or a row already settled differently) is recorded rather than silently overwritten.
   */
  settle(input: {
    orgId: string;
    checkoutId: string;
    provider: string;
    state: "paid" | "failed" | "refunded";
    amountMinor?: number;
    currency?: string;
    paidAt?: Date;
    meta?: Record<string, unknown>;
  }): Promise<SubmissionDTO | null>;
}

export interface FormPaymentsDeps {
  checkout?: FormCheckoutPort;
  submissions: Pick<FormSubmissionsRepository, "findByCheckoutId" | "settlePayment">;
  now?: () => Date;
}

export const PAYMENT_UNAVAILABLE_MESSAGE =
  "this deployment has no checkout provider configured, so a paid form cannot be published or submitted";

export function createFormPaymentsService(deps: FormPaymentsDeps): FormPaymentsService {
  const now = deps.now ?? (() => new Date());

  function priceOf(definition: FormDefinition): { amountMinor: number; currency: string } | null {
    const fields = definition.fields.filter((field) => field.type === "payment");
    if (fields.length === 0) return null;
    let amountMinor = 0;
    let currency: string | null = null;
    for (const field of fields) {
      const price = field.price;
      if (!price) {
        throw new DomainError(
          `payment field '${field.key}' has no pinned price`,
          "FORM_PAYMENT_PRICE_MISSING",
          409,
          { field: field.key },
        );
      }
      if (currency !== null && price.currency !== currency) {
        // One checkout, one currency. Two currencies in one form is a product decision nobody has taken, and
        // adding the amounts would have been silently wrong.
        throw new DomainError(
          "a form cannot mix currencies in one checkout",
          "FORM_PAYMENT_CURRENCY_MISMATCH",
          409,
          { field: field.key },
        );
      }
      currency = price.currency;
      amountMinor += price.amountMinor;
    }
    // `currency` is set whenever there is at least one payment field with a price.
    return { amountMinor, currency: currency ?? "" };
  }

  return {
    priceOf,

    async createForSubmission(input) {
      const price = priceOf(input.definition);
      if (!price) return null;
      if (!deps.checkout) {
        throw new ServiceUnavailableError(PAYMENT_UNAVAILABLE_MESSAGE);
      }
      const pending: SubmissionPayment = {
        provider: null,
        checkoutId: null,
        amountMinor: price.amountMinor,
        currency: price.currency,
        state: "awaiting_payment",
        paidAt: null,
      };
      let session: CheckoutSession;
      try {
        session = await deps.checkout.createSession({
          orgId: input.orgId,
          formId: input.formId,
          formVersion: input.formVersion,
          submissionId: input.submissionId,
          amountMinor: price.amountMinor,
          currency: price.currency,
          ...(input.successUrl === undefined ? {} : { successUrl: input.successUrl }),
          ...(input.cancelUrl === undefined ? {} : { cancelUrl: input.cancelUrl }),
          idempotencyKey: input.idempotencyKey,
        });
      } catch (cause) {
        // The row stays `awaiting_payment` with the failure recorded: the operator sees the abandonment, and the
        // visitor gets an error they can retry — nothing is silently swallowed.
        noteSwallowed("forms.payments.create-session", cause);
        throw new ServiceUnavailableError("the payment provider is unavailable — try again");
      }
      return {
        payment: { ...pending, provider: session.provider, checkoutId: session.checkoutId },
        redirectUrl: session.redirectUrl,
      };
    },

    async settle(input) {
      const row = await deps.submissions.findByCheckoutId(input.orgId, input.checkoutId);
      if (!row) return null;
      const stored = row.payment;
      // Amount and currency are compared, never adopted: a provider that settles a different amount than the frozen
      // price table said is a dispute, not an update.
      if (
        stored?.amountMinor != null &&
        input.amountMinor !== undefined &&
        input.amountMinor !== stored.amountMinor
      ) {
        throw new ConflictError("the settled amount does not match the amount the form charged", {
          checkoutId: input.checkoutId,
          expected: stored.amountMinor,
          received: input.amountMinor,
        });
      }
      if (
        stored?.currency != null &&
        input.currency !== undefined &&
        input.currency.toUpperCase() !== stored.currency.toUpperCase()
      ) {
        throw new ConflictError("the settled currency does not match the form's currency", {
          checkoutId: input.checkoutId,
        });
      }
      // A row already settled `paid` stays paid: a late `failed` from a retried webhook must not un-pay it.
      if (stored?.state === "paid" && input.state !== "refunded") return row;
      return deps.submissions.settlePayment(input.orgId, row.id, {
        state: input.state,
        provider: input.provider,
        checkoutId: input.checkoutId,
        paidAt: input.state === "paid" ? (input.paidAt ?? now()) : null,
        ...(input.meta === undefined ? {} : { meta: input.meta }),
      });
    },
  };
}

/** The stored answer for a payment field (never accepted from a request — RFC-FORM-003 §3.3). */
export function paymentAnswer(payment: SubmissionPayment): FormPaymentAnswer {
  return {
    checkoutId: payment.checkoutId,
    provider: payment.provider,
    amountMinor: payment.amountMinor ?? 0,
    currency: payment.currency ?? "",
    state: payment.state ?? "awaiting_payment",
  };
}
