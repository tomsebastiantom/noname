import type { FormDefinition, FormPaymentAnswer } from "@noname/documents";
import {
  ConflictError,
  DomainError,
  ServiceUnavailableError,
} from "../../kernel/errors/domain-error";
import { noteSwallowed } from "../../platform/swallowed";
import { FormEvents } from "./events";
import type {
  FormSubmissionsRepository,
  FormsService,
  SubmissionDTO,
  SubmissionPayment,
} from "./ports";

/**
 * Money in a form without a second gateway (RFC-FORM-003 §3.3 / D2).
 *
 * The form system owns **no** part of the payment: it creates a `commerce.checkout` session through a port, stores
 * the reference it got back, and lets the provider's webhook settle the row. That is the whole design, and it is
 * what keeps one idempotency story, one refund surface and one compliance review in the repo.
 *
 * Two rules are enforced here rather than documented:
 *
 * - **The amount is computed from the frozen form version**, never from a request body.
 * - **No card data exists in this domain.** The reference is `{provider, checkoutId, amountMinor, currency, state}`.
 *
 * Settlement has two failure modes the first version had:
 *
 * - a browser retry re-attached `awaiting_payment` to a **paid** row (losing `paid_at` and the answer state). The
 *   service now drives from the row it got back and only creates a checkout when the row has none;
 * - a refund nulled `paid_at`. A refund is not a new payment: the instant the money arrived stays.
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
 * The checkout port. Implemented by `adapters/integration-checkout.ts` over the integration layer's
 * `checkout.create` operation (the same provider binding commerce uses), so the form does not import commerce's
 * service and there is still one provider integration path.
 */
export interface FormCheckoutPort {
  /** Is this tenant able to take money at all? The publish gate asks before a paid form goes live. */
  available(orgId: string): Promise<boolean>;
  createSession(input: CheckoutSessionInput): Promise<CheckoutSession>;
}

export interface FormPaymentsService {
  /** The amount and currency the frozen contract charges, or null when the form has no payment field. */
  priceOf(definition: FormDefinition): { amountMinor: number; currency: string } | null;
  /**
   * Creates the checkout for a row that already exists **and has no checkout yet**, and records the reference on
   * it. Returns null when there is nothing to do (no price, or a row that is already settled/awaiting).
   */
  createForSubmission(input: {
    orgId: string;
    formId: string;
    formVersion: number;
    submissionId: string;
    definition: FormDefinition;
    /** The row as stored; drives the "already has a checkout" decision instead of rebuilding one. */
    row?: SubmissionDTO | null;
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
  /** Resolves the frozen definition so a settlement can patch the stored answer, not only the columns. */
  forms?: Pick<FormsService, "resolveVersion">;
  /** Publishes `forms.payment_settled` once a settlement changed the row. */
  emit?: (event: string, payload: unknown) => void;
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
      // Drive from the stored row: a retried submit of a paid row must not create a second session, and a row that
      // already has a checkout returns the reference it holds.
      const current = input.row?.payment ?? null;
      if (current?.state === "paid") return null;
      if (current?.checkoutId) {
        return {
          payment: current,
          redirectUrl: (current as SubmissionPayment & { redirectUrl?: string }).redirectUrl ?? "",
        };
      }
      const pending: SubmissionPayment = {
        provider: null,
        checkoutId: null,
        amountMinor: price.amountMinor,
        currency: price.currency,
        state: "awaiting_payment",
        paidAt: null,
        redirectUrl: null,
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

      // The stored answer must agree with the columns, or the admin detail and the CSV show "awaiting_payment"
      // beside a paid row. The patch is built from the frozen definition, not from key guessing.
      const dataPatch = await answerPatch(deps, row, input);
      const settled = await deps.submissions.settlePayment(
        input.orgId,
        row.id,
        {
          state: input.state,
          provider: input.provider,
          checkoutId: input.checkoutId,
          // Only a paid event carries the instant; a refund keeps the original.
          paidAt: input.state === "paid" ? (input.paidAt ?? now()) : null,
          ...(input.meta === undefined ? {} : { meta: input.meta }),
        },
        dataPatch,
      );
      if (settled && deps.emit) {
        deps.emit(FormEvents.PAYMENT_SETTLED, {
          orgId: input.orgId,
          formId: settled.formId,
          submissionId: settled.id,
          checkoutId: input.checkoutId,
          provider: input.provider,
          state: input.state,
        });
      }
      return settled;
    },
  };
}

/** The payment answers on the row, updated to the settled state (one per payment field of the frozen revision). */
async function answerPatch(
  deps: FormPaymentsDeps,
  row: SubmissionDTO,
  settlement: { state: "paid" | "failed" | "refunded"; provider: string; checkoutId: string },
): Promise<Record<string, unknown> | undefined> {
  if (!deps.forms) return undefined;
  const snapshot = await deps.forms.resolveVersion(row.orgId, row.formId, row.formVersion);
  if (!snapshot) return undefined;
  const keys = snapshot.definition.fields
    .filter((field) => field.type === "payment")
    .map((field) => field.key);
  if (keys.length === 0) return undefined;
  const existing = paymentAnswer(
    row.payment ?? {
      provider: settlement.provider,
      checkoutId: settlement.checkoutId,
      amountMinor: null,
      currency: null,
      state: settlement.state,
      paidAt: null,
      redirectUrl: null,
    },
  );
  const answer: FormPaymentAnswer = {
    ...existing,
    provider: settlement.provider,
    checkoutId: settlement.checkoutId,
    state: settlement.state,
  };
  return Object.fromEntries(keys.map((key) => [key, answer]));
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
