export const FormEvents = {
  /** One row exists. Payload carries ids only — no answers, no addresses. */
  SUBMITTED: "forms.submitted",
  PUBLISHED: "forms.published",
  /** Double opt-in returned (RFC-FORM-003 §3.5): the address is now marketing-eligible. Ids only. */
  CONFIRMED: "forms.confirmed",
  /** A deliberate opt-out from a form link (§3.5): the withdrawal and, for `scope:'all'`, the suppression. */
  OPTED_OUT: "forms.opted_out",
  /** The provider settled a form payment (§3.3). `forms.paid` is emitted by no browser. */
  PAYMENT_SETTLED: "forms.payment_settled",
} as const;
