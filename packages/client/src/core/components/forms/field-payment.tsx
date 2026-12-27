import type { FormField } from "@noname/documents";
import type { ComponentCtx } from "../types";
import { fieldLabel, formatMoney, paymentSummary } from "./capture-model";

/**
 * `FieldPayment` — the form's half of "money is a checkout reference" (RFC-FORM-003 §3.3 / D2).
 *
 * The block shows the amount the **frozen contract** pins and the settlement state the server reports. It has no
 * input: the visitor does not type an amount, and no card field exists anywhere in the form system. When a submit
 * returned a `redirectUrl`, the visitor is sent to the provider's own page.
 */

export type FieldPaymentProps = {
  name: string;
  label: string;
  amountMinor: number;
  currency: string;
  priceLabel?: string | null;
  state?: "awaiting_payment" | "paid" | "failed" | "refunded" | null;
  /** Set by the submit result; the provider's page. */
  redirectUrl?: string | null;
  /** Rendered only when the server reports a settlement state or redirect; previews may omit it. */
  labels?: FormPaymentLabels;
};

export type FormPaymentLabels = {
  formPaymentStateAwaitingLabel: string;
  formPaymentStatePaidLabel: string;
  formPaymentStateFailedLabel: string;
  formPaymentStateRefundedLabel: string;
  formPaymentContinueLabel: string;
};

export function FieldPayment({ props }: ComponentCtx<FieldPaymentProps>) {
  const state = props.state ?? null;
  const stateLabel =
    state === "awaiting_payment"
      ? props.labels?.formPaymentStateAwaitingLabel
      : state === "paid"
        ? props.labels?.formPaymentStatePaidLabel
        : state === "failed"
          ? props.labels?.formPaymentStateFailedLabel
          : state === "refunded"
            ? props.labels?.formPaymentStateRefundedLabel
            : state;
  return (
    <div className="space-y-1" id={props.name}>
      <p className="text-sm font-medium">{props.label}</p>
      <p className="text-sm">
        {formatMoney(props.amountMinor, props.currency)}
        {props.priceLabel ? (
          <span className="text-muted-foreground"> · {props.priceLabel}</span>
        ) : null}
      </p>
      {stateLabel ? <p className="text-xs text-muted-foreground">{stateLabel}</p> : null}
      {props.redirectUrl && props.labels ? (
        // A real anchor, not an automatic redirect on render: the visitor must be able to see where they are going,
        // and a browser that blocks the navigation still has a link to click.
        <a className="text-sm underline" href={props.redirectUrl} rel="noreferrer noopener">
          {props.labels.formPaymentContinueLabel}
        </a>
      ) : null}
    </div>
  );
}

/** The catalog block's props, derived from the pinned price table. */
export function paymentFieldProps(field: FormField) {
  return {
    name: field.key,
    label: fieldLabel(field),
    amountMinor: field.price?.amountMinor ?? 0,
    currency: field.price?.currency ?? "USD",
    priceLabel: field.price?.label ?? null,
    state: null,
    redirectUrl: null,
  };
}

export { paymentSummary };
