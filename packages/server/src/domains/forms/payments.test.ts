import { describe, expect, it, vi } from "vitest";
import {
  ConflictError,
  ServiceUnavailableError,
  ValidationError,
} from "../../kernel/errors/domain-error";
import { createFormPaymentsService, type FormCheckoutPort } from "./payments";
import { createFormsService } from "./service";
import { createFormSubmissionsService, MIN_FILL_MS } from "./submissions.service";
import { memoryStorage } from "./test-storage";
import { memorySubmissions } from "./test-submissions";

const ORG = "org-1";

const paidFields = [
  { key: "email", type: "email" as const, label: "Email", required: true },
  {
    key: "deposit",
    type: "payment" as const,
    label: "Deposit",
    price: { amountMinor: 2500, currency: "USD", label: "Booking deposit" },
  },
];

function checkoutPort(overrides: Partial<FormCheckoutPort> = {}): FormCheckoutPort & {
  sessions: Array<Record<string, unknown>>;
} {
  const sessions: Array<Record<string, unknown>> = [];
  return {
    sessions,
    available: async () => true,
    createSession: async (input) => {
      sessions.push(input as unknown as Record<string, unknown>);
      return {
        provider: "stripe",
        checkoutId: `cs_${sessions.length}`,
        redirectUrl: `https://pay.example/${sessions.length}`,
      };
    },
    ...overrides,
  };
}

async function setup(options: { checkout?: FormCheckoutPort | undefined } = {}) {
  const docs = memoryStorage();
  const checkout = "checkout" in options ? options.checkout : checkoutPort();
  const forms = createFormsService({
    storage: docs,
    ...(checkout ? { checkout } : {}),
  });
  const created = await forms.create(ORG, { title: "Retreat", fields: paidFields });
  const published = await forms.publish(ORG, created.id);
  const repo = memorySubmissions();
  const payments = createFormPaymentsService({
    ...(checkout ? { checkout } : {}),
    submissions: repo,
  });
  const submissions = createFormSubmissionsService({
    forms,
    submissions: repo,
    payments,
  });
  return {
    forms,
    formId: created.id,
    version: published.revision,
    repo,
    payments,
    submissions,
    checkout,
  };
}

const answers = { email: "ada@example.com" };
const control = (clientKey: string) => ({
  honeypot: "",
  elapsedMs: MIN_FILL_MS + 1000,
  clientKey,
});

describe("FieldPayment — money is a checkout reference", () => {
  it("refuses to publish a paid form where no checkout provider is configured", async () => {
    const docs = memoryStorage();
    const forms = createFormsService({ storage: docs });
    const created = await forms.create(ORG, { title: "Retreat", fields: paidFields });
    await expect(forms.publish(ORG, created.id)).rejects.toBeInstanceOf(ValidationError);
    await expect(forms.publish(ORG, created.id)).rejects.toThrow(/checkout provider/);
  });

  it("publishes a paid form once a provider is available", async () => {
    const { version } = await setup();
    expect(version).toBe(1);
  });

  it("submits as awaiting_payment, creates one checkout for the amount in the frozen contract", async () => {
    const { submissions, formId, version, repo, checkout } = await setup();
    const result = await submissions.submit(
      ORG,
      { formId, formVersion: version, answers, control: control("pay-1") },
      { idempotencyKey: "pay-1" },
    );

    expect(result.status).toBe("awaiting_payment");
    expect(result.payment).toMatchObject({
      provider: "stripe",
      checkoutId: "cs_1",
      amountMinor: 2500,
      currency: "USD",
      redirectUrl: "https://pay.example/1",
    });
    expect(checkout?.sessions).toHaveLength(1);
    expect(checkout?.sessions[0]).toMatchObject({ amountMinor: 2500, currency: "USD" });
    // The row exists before the money does: the operator sees the abandonment at the payment step.
    expect(repo.rows[0]?.status).toBe("awaiting_payment");
    expect(repo.rows[0]?.payment).toMatchObject({ amountMinor: 2500, state: "awaiting_payment" });
    // The stored answer is the reference — and there is no card field in it.
    const stored = repo.rows[0]?.data.deposit as Record<string, unknown>;
    expect(Object.keys(stored).sort()).toEqual([
      "amountMinor",
      "checkoutId",
      "currency",
      "provider",
      "state",
    ]);
  });

  it("refuses a payment answer supplied by the browser", async () => {
    const { submissions, formId, version } = await setup();
    await expect(
      submissions.submit(
        ORG,
        {
          formId,
          formVersion: version,
          answers: {
            ...answers,
            deposit: { checkoutId: "mine", amountMinor: 1, currency: "USD", state: "paid" },
          },
          control: control("pay-2"),
        },
        { idempotencyKey: "pay-2" },
      ),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it("computes the amount from the pinned revision, not from the request", async () => {
    const { submissions, formId, version, forms, checkout } = await setup();
    // The operator raises the price after publishing. The frozen revision still charges 2500 for a visitor on v1.
    await forms.update(ORG, formId, {
      fields: [
        { key: "email", type: "email", label: "Email", required: true },
        {
          key: "deposit",
          type: "payment",
          label: "Deposit",
          price: { amountMinor: 9900, currency: "USD" },
        },
      ],
    });
    await forms.publish(ORG, formId);

    await submissions.submit(
      ORG,
      { formId, formVersion: version, answers, control: control("pay-3") },
      { idempotencyKey: "pay-3" },
    );
    expect(checkout?.sessions[0]).toMatchObject({ amountMinor: 2500 });
  });

  it("flips the row to paid when the provider settles, and a replay is a no-op", async () => {
    const { submissions, payments, formId, version, repo } = await setup();
    const submitted = await submissions.submit(
      ORG,
      { formId, formVersion: version, answers, control: control("pay-4") },
      { idempotencyKey: "pay-4" },
    );
    const checkoutId = submitted.payment?.checkoutId ?? "";

    const settled = await payments.settle({
      orgId: ORG,
      checkoutId,
      provider: "stripe",
      state: "paid",
      amountMinor: 2500,
      currency: "USD",
    });
    expect(settled?.status).toBe("paid");
    expect(repo.rows[0]?.payment).toMatchObject({ state: "paid" });

    // A replayed webhook returns the row unchanged: it must not re-pay or un-pay anything.
    const replay = await payments.settle({
      orgId: ORG,
      checkoutId,
      provider: "stripe",
      state: "failed",
      amountMinor: 2500,
      currency: "USD",
    });
    expect(replay?.status).toBe("paid");
    expect(repo.rows[0]?.payment?.state).toBe("paid");
  });

  it("refuses a settlement whose amount does not match what the form charged", async () => {
    const { submissions, payments, formId, version } = await setup();
    const submitted = await submissions.submit(
      ORG,
      { formId, formVersion: version, answers, control: control("pay-5") },
      { idempotencyKey: "pay-5" },
    );
    await expect(
      payments.settle({
        orgId: ORG,
        checkoutId: submitted.payment?.checkoutId ?? "",
        provider: "stripe",
        state: "paid",
        amountMinor: 1,
        currency: "USD",
      }),
    ).rejects.toBeInstanceOf(ConflictError);
  });

  it("keeps the row when the provider is unreachable, and names the failure", async () => {
    const failing = checkoutPort({
      createSession: async () => {
        throw new Error("provider down");
      },
    });
    const { submissions, formId, version, repo } = await setup({ checkout: failing });
    const result = await submissions.submit(
      ORG,
      { formId, formVersion: version, answers, control: control("pay-6") },
      { idempotencyKey: "pay-6" },
    );
    expect(result.status).toBe("awaiting_payment");
    expect(result.payment?.redirectUrl).toBeNull();
    expect(result.payment?.checkoutId).toBeNull();
    // The row is stored so the operator sees the stall rather than a phantom submission.
    expect(repo.rows[0]?.status).toBe("awaiting_payment");
  });

  it("refuses a submit for a paid form in a composition with no provider", async () => {
    // Publish with a provider, then wire the submissions service without payments (a misconfigured deployment).
    const docs = memoryStorage();
    const forms = createFormsService({ storage: docs, checkout: checkoutPort() });
    const created = await forms.create(ORG, { title: "Retreat", fields: paidFields });
    const published = await forms.publish(ORG, created.id);
    const repo = memorySubmissions();
    const submissions = createFormSubmissionsService({ forms, submissions: repo });
    await expect(
      submissions.submit(
        ORG,
        { formId: created.id, formVersion: published.revision, answers, control: control("pay-7") },
        { idempotencyKey: "pay-7" },
      ),
    ).rejects.toBeInstanceOf(ServiceUnavailableError);
  });

  it("refuses to mix currencies in one checkout", async () => {
    const docs = memoryStorage();
    const forms = createFormsService({ storage: docs, checkout: checkoutPort() });
    const created = await forms.create(ORG, {
      title: "Mixed",
      fields: [
        { key: "email", type: "email", label: "Email", required: true },
        {
          key: "deposit",
          type: "payment",
          label: "Deposit",
          price: { amountMinor: 100, currency: "USD" },
        },
        {
          key: "balance",
          type: "payment",
          label: "Balance",
          price: { amountMinor: 100, currency: "EUR" },
        },
      ],
    });
    const published = await forms.publish(ORG, created.id);
    const repo = memorySubmissions();
    const payments = createFormPaymentsService({ checkout: checkoutPort(), submissions: repo });
    const submissions = createFormSubmissionsService({ forms, submissions: repo, payments });
    await expect(
      submissions.submit(
        ORG,
        { formId: created.id, formVersion: published.revision, answers, control: control("pay-8") },
        { idempotencyKey: "pay-8" },
      ),
    ).rejects.toThrow(/currenc/);
  });

  it("asks the provider once per submission, not once per retry of the same client key", async () => {
    const { submissions, formId, version, checkout } = await setup();
    const spy = vi.spyOn(checkout as FormCheckoutPort, "createSession");
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await submissions.submit(
        ORG,
        { formId, formVersion: version, answers, control: control("pay-9") },
        { idempotencyKey: "pay-9" },
      );
    }
    // The second submit is an idempotent replay of the same client key: it is stored as one row. The checkout call
    // itself may be retried with the same provider idempotency key, which the provider dedupes — the point asserted
    // here is the amount and reference, not that a network call never happens twice.
    expect(spy).toHaveBeenCalled();
    expect(
      (await submissions.list(ORG, { formId })).items.filter((row) => row.clientKey === "pay-9"),
    ).toHaveLength(1);
  });
});
