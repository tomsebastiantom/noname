import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { handleDomainError } from "../../../kernel/errors/error-handler";
import { formDefinitionDigest } from "../../../kernel/forms-digest";
import { createFormsService } from "../service";
import { memoryStorage } from "../test-storage";

/**
 * The **request-side field mapping** (walk-c D-01/D-02).
 *
 * `/api/forms` does not hand the body to the service: `toFormInput`/`toFormPatch` run it through `fieldConditions`,
 * which rebuilt each field from a hand-maintained member list. That list dropped `file` and `price`, so a `file`
 * field's upload policy vanished on save (the ticket was then minted from the defaults) and a `payment` form could
 * not be created at all — the write dropped the price and the stored-definition validator refused it with
 * `400 "a payment field needs a positive integer price in minor units"` (the walk's D-01).
 *
 * These tests use the **real** forms service over the in-memory document store, deliberately: with the service mocked
 * (as in `routes.test.ts`) the 400 cannot happen, and the walk's refusal is exactly what has to be reproduced. The
 * assertions are on the document that was stored, read back through the API response, so a member that the wire
 * mapping drops is invisible to `expect.objectContaining({ type: "file" })` and visible here.
 */
vi.mock("../../../kernel/auth/http/guards", () => ({
  requireHumanPermission: async () => ({ userId: "user-1", orgId: "org-1" }),
}));

const { createFormsRoutes, WIRE_FIELD_COVERAGE } = await import("./routes");

const ORG = "org-1";

const json = (body: unknown) => ({
  method: "POST" as const,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});
const put = (body: unknown) => ({
  method: "PUT" as const,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

const EMAIL_FIELD = { key: "email", type: "email", label: "Email", required: true };

/** A `file` field with a policy that differs from every default, and a per-answer ceiling. */
const FILE_FIELD = {
  key: "attachment",
  type: "file",
  label: "Attachments",
  file: { maxBytes: 2_097_152, allowedMimes: ["image/png", "application/pdf"] },
  constraints: { maxFiles: 3 },
};

/** A `payment` field: the price is part of the frozen contract, so the server must store it (RFC-FORM-003 §3.3). */
const PAYMENT_FIELD = {
  key: "deposit",
  type: "payment",
  label: "Deposit",
  price: { amountMinor: 2500, currency: "USD", label: "Deposit" },
};

type Field = Record<string, unknown>;

function createApp() {
  const storage = memoryStorage();
  const forms = createFormsService({ storage });
  const app = new Hono();
  // The production error mapping: a DomainError keeps its status, anything else is a 500.
  app.onError((error, c) => handleDomainError(error, c) ?? c.json({ error: "internal" }, 500));
  app.use("*", async (c, next) => {
    c.set("orgId", ORG);
    await next();
  });
  app.route("/", createFormsRoutes(forms, {} as never));
  return { app, storage };
}

/** The fields as the **stored document** holds them — not as the request sent them. */
function storedFields(storage: ReturnType<typeof memoryStorage>): Field[] {
  return (storage.rows[0]?.data.fields ?? []) as Field[];
}

async function createdDefinition(response: Response): Promise<{ fields: Field[] }> {
  const body = (await response.json()) as { data: { definition: { fields: Field[] } } };
  return body.data.definition;
}

describe("the form field wire mapping", () => {
  it("keeps a file field's upload policy and its per-answer ceiling", async () => {
    const { app, storage } = createApp();
    const res = await app.request(
      "/",
      json({ title: "Uploads", fields: [EMAIL_FIELD, FILE_FIELD] }),
    );
    expect(res.status).toBe(201);

    // The policy the ticket is minted from, and `constraints.maxFiles` — the upload ceiling the quota reads.
    // Both were absent from the request schema, so zod stripped them before `fieldConditions` ran.
    expect(storedFields(storage)[1]).toEqual(FILE_FIELD);

    // And the response carries them: a save the operator cannot read back is not a save.
    const echoed = (await createdDefinition(res)).fields[1];
    expect(echoed).toEqual(FILE_FIELD);
  });

  it("creates a payment form and stores the pinned price", async () => {
    const { app, storage } = createApp();
    const res = await app.request(
      "/",
      json({ title: "Deposit", fields: [EMAIL_FIELD, PAYMENT_FIELD] }),
    );

    // On the parent this is `400 { error: "deposit: a payment field needs a positive integer price in minor units" }`
    // — the write dropped `price` before the service validated the definition, and no payment form could be authored.
    expect(res.status).toBe(201);
    expect(storedFields(storage)[1]).toEqual(PAYMENT_FIELD);
    expect((await createdDefinition(res)).fields[1]).toEqual(PAYMENT_FIELD);
  });

  it("keeps both members on update, because the same mapping serves POST and PUT", async () => {
    const { app, storage } = createApp();
    const created = await app.request("/", json({ title: "Walk", fields: [EMAIL_FIELD] }));
    const createdRow = (await created.json()) as {
      data: { id: string; definition: unknown };
    };
    const formId = createdRow.data.id;

    const res = await app.request(
      `/${formId}`,
      put({
        title: "Walk",
        fields: [EMAIL_FIELD, FILE_FIELD, PAYMENT_FIELD],
        baseHash: formDefinitionDigest(createdRow.data.definition),
      }),
    );
    expect(res.status).toBe(200);
    const fields = storedFields(storage);
    expect(fields[1]).toEqual(FILE_FIELD);
    expect(fields[2]).toEqual(PAYMENT_FIELD);
  });

  /**
   * The completeness assertion, and the reason the fix is not "add two lines": the mapping is a copy of `FormField`,
   * and a copy with two members restored is a copy that will drift again. This field carries **every** member the
   * domain type declares, so a member the wire silently drops fails the deep-equal by name.
   */
  it("round-trips every member a FormField declares", async () => {
    const everyMember: Field = {
      key: "attachment",
      type: "file",
      label: { en: "Attachments", fr: "Pièces jointes" },
      required: true,
      helper: "Up to three files",
      placeholder: "Choose a file",
      options: [
        { value: "studio", label: "Studio" },
        { value: "tuition", label: "Tuition" },
      ],
      constraints: {
        minLength: 1,
        maxLength: 120,
        min: 1,
        max: 9,
        pattern: "^.+$",
        rows: 3,
        maxRating: 5,
        maxFiles: 3,
      },
      consent: { purpose: "intake", version: "2026-12", policyHref: "/privacy" },
      file: { maxBytes: 1_048_576, allowedMimes: ["image/png"] },
      price: { amountMinor: 100, currency: "EUR", label: "Handling" },
      visibleIf: { all: [{ field: "email", operator: "exists" }] },
      requiredIf: { all: [{ field: "email", operator: "exists" }] },
    };

    const { app, storage } = createApp();
    const res = await app.request(
      "/",
      json({ title: "Everything", fields: [EMAIL_FIELD, everyMember] }),
    );
    expect(res.status).toBe(201);

    const stored = storedFields(storage)[1];
    if (!stored) throw new Error("the stored document has no second field");
    // Every key of the type, present on the stored document. A missing member shows up here by name.
    expect(Object.keys(stored).sort()).toEqual(Object.keys(everyMember).sort());
    expect(stored).toEqual(everyMember);
  });

  it("keeps the stored-definition refusal for a payment field that carries no price", async () => {
    // The other half of the fix: `price` survives the wire now, so the validator's refusal must still reach the caller
    // when the price really is missing. Without this pin, "the payment form is accepted" could be satisfied by
    // weakening the validator instead of by keeping the price.
    const { app } = createApp();
    const res = await app.request(
      "/",
      json({
        title: "No price",
        fields: [EMAIL_FIELD, { key: "deposit", type: "payment", label: "Deposit" }],
      }),
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string };
    expect(body.error).toContain("a payment field needs a positive integer price in minor units");
  });

  /**
   * The wire schema is the only mirror of `FormField` left (`fieldConditions` no longer re-lists the members), and
   * `WIRE_FIELD_COVERAGE` in `routes.ts` is what keeps it one: the type resolves to a `{ missingFromWire }` object
   * naming the member when one is missing, so `pnpm typecheck` — not this test — is the gate that fails. Pinned here
   * so the export cannot be deleted in the same edit that would let the schema drift again.
   */
  it("is gated against the domain type by the compile-time coverage check", () => {
    expect(WIRE_FIELD_COVERAGE).toEqual({
      field: true,
      constraints: true,
      file: true,
      price: true,
      extras: true,
    });
  });
});
