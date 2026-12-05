import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Route wiring for the forms admin API.
 *
 * Authorization itself is covered by the guards' own tests; here `requireHumanPermission` is stubbed to an
 * authenticated operator so these tests stay about the surface the panel calls: shapes, status codes, and which
 * org/target each handler receives.
 */
vi.mock("../../../kernel/auth/http/guards", () => ({
  requireHumanPermission: async () => ({ userId: "user-1", orgId: "org-1" }),
}));

const { createFormsRoutes } = await import("./routes");

const FORM_ID = "11111111-1111-4111-8111-111111111111";
const SUBMISSION_ID = "22222222-2222-4222-8222-222222222222";

type FormRow = {
  id: string;
  orgId: string;
  slug: string;
  status: "draft" | "published" | "archived";
  revision: number;
  definition: {
    title: string;
    description: string | null;
    fields: { key: string; type: string; label: string; required?: boolean }[];
  };
  createdAt: Date;
  updatedAt: Date;
};

const form: FormRow = {
  id: FORM_ID,
  orgId: "org-1",
  slug: "spring-intake",
  status: "draft",
  revision: 0,
  definition: {
    title: "Spring intake",
    description: null,
    fields: [{ key: "email", type: "email", label: "Email", required: true }],
  },
  createdAt: new Date(),
  updatedAt: new Date(),
};

function createApp(overrides: Record<string, unknown> = {}) {
  const forms = {
    list: vi.fn(async () => [form]),
    get: vi.fn(async () => form),
    create: vi.fn(async (_orgId: string, input: unknown) => ({
      ...form,
      definition: { ...form.definition, ...(input as object) },
    })),
    update: vi.fn(async () => ({ ...form, revision: 1 })),
    publish: vi.fn(async () => ({
      form: { ...form, status: "published", revision: 1 },
      revision: 1,
    })),
    archive: vi.fn(async () => ({ ...form, status: "archived" })),
    ...overrides,
  };
  const submissions = {
    list: vi.fn(async () => ({ items: [], nextBefore: null })),
    get: vi.fn(async () => null),
    softDelete: vi.fn(async () => ({ id: SUBMISSION_ID, status: "deleted" })),
    exportCsv: vi.fn(async () => ({
      csv: "id,created_at\r\n1,x",
      truncated: false,
      rowCount: 1,
      cap: 10_000,
    })),
  };
  const app = new Hono();
  app.onError((_error, c) => c.json({ error: "failed" }, 400));
  app.use("*", async (c, next) => {
    c.set("orgId", "org-1");
    await next();
  });
  app.route("/", createFormsRoutes(forms as never, submissions as never));
  return { app, forms, submissions };
}

const json = (body: unknown) => ({
  method: "POST" as const,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

describe("forms admin routes", () => {
  let harness: ReturnType<typeof createApp>;

  beforeEach(() => {
    harness = createApp();
  });

  it("lists forms for the org", async () => {
    const res = await harness.app.request("/");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: FormRow[] };
    expect(body.data[0]?.slug).toBe("spring-intake");
    expect(harness.forms.list).toHaveBeenCalledWith("org-1");
  });

  it("creates a form and validates the body", async () => {
    const res = await harness.app.request(
      "/",
      json({ title: "Spring intake", fields: [{ key: "email", type: "email", label: "Email" }] }),
    );
    expect(res.status).toBe(201);
    expect(harness.forms.create).toHaveBeenCalledWith(
      "org-1",
      expect.objectContaining({ title: "Spring intake" }),
    );

    const invalid = await harness.app.request("/", json({ title: "No fields" }));
    expect(invalid.status).toBe(400);
  });

  it("accepts file and payment fields and the capture settings the schema used to strip", async () => {
    const res = await harness.app.request(
      "/",
      json({
        title: "Capture",
        fields: [
          { key: "email", type: "email", label: "Email" },
          {
            key: "attachment",
            type: "file",
            label: "Attachment",
            file: { maxBytes: 1_048_576, allowedMimes: ["image/png"] },
          },
          {
            key: "deposit",
            type: "payment",
            label: "Deposit",
            price: { amountMinor: 2500, currency: "USD" },
          },
        ],
        settings: {
          partialCapture: { enabled: true, retentionDays: 30 },
          captcha: { provider: "turnstile", siteKey: "site-key" },
          spamHeuristics: "log",
          doubleOptIn: true,
        },
      }),
    );
    expect(res.status).toBe(201);
    expect(harness.forms.create).toHaveBeenCalledWith(
      "org-1",
      expect.objectContaining({
        fields: expect.arrayContaining([
          expect.objectContaining({ key: "attachment", type: "file" }),
          expect.objectContaining({ key: "deposit", type: "payment" }),
        ]),
        settings: expect.objectContaining({
          partialCapture: expect.objectContaining({ enabled: true }),
          doubleOptIn: true,
        }),
      }),
    );
  });

  it("returns 404 for a missing form", async () => {
    harness = createApp({ get: vi.fn(async () => null) });
    const res = await harness.app.request(`/${FORM_ID}`);
    expect(res.status).toBe(404);
  });

  it("publishes and archives", async () => {
    const published = await harness.app.request(`/${FORM_ID}/publish`, { method: "POST" });
    expect(published.status).toBe(200);
    expect(harness.forms.publish).toHaveBeenCalledWith("org-1", FORM_ID);

    const archived = await harness.app.request(`/${FORM_ID}/archive`, { method: "POST" });
    expect(archived.status).toBe(200);
  });

  it("lists submissions with filters", async () => {
    const res = await harness.app.request(`/${FORM_ID}/submissions?status=spam&limit=10`);
    expect(res.status).toBe(200);
    expect(harness.submissions.list).toHaveBeenCalledWith(
      "org-1",
      expect.objectContaining({ formId: FORM_ID, status: "spam", limit: 10 }),
    );
  });

  it("soft deletes a submission", async () => {
    const res = await harness.app.request(`/submissions/${SUBMISSION_ID}`, { method: "DELETE" });
    expect(res.status).toBe(200);
    expect(harness.submissions.softDelete).toHaveBeenCalledWith("org-1", SUBMISSION_ID);
  });

  it("exports CSV with a download content type", async () => {
    const res = await harness.app.request(`/${FORM_ID}/submissions.csv`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/csv");
    expect(await res.text()).toContain("id,created_at");
  });

  it("carries the logic sections through without stripping or asserting them at the wire", async () => {
    // The wire schema bounds their count (`z.unknown()`); the grammar is validated by the service. The failure this
    // pins is a `z.object` field quietly dropping `visibleIf`/`steps`, which loses an operator's logic on save.
    const body = {
      title: "Branching",
      fields: [
        { key: "email", type: "email", label: "Email" },
        {
          key: "amount",
          type: "number",
          label: "Amount",
          visibleIf: { all: [{ field: "email", operator: "exists" }] },
        },
      ],
      steps: [{ key: "one", title: "One", fields: ["email", "amount"] }],
      endings: [{ key: "thanks", title: "Thanks", default: true }],
      computed: [
        { key: "deposit", label: "Deposit", expression: { mul: [{ field: "amount" }, 0.25] } },
      ],
      logicTests: [],
      settings: { hiddenFieldPolicy: "drop" },
    };
    const res = await harness.app.request(`/${FORM_ID}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    expect(res.status).toBe(200);
    expect(harness.forms.update).toHaveBeenCalledWith(
      "org-1",
      FORM_ID,
      expect.objectContaining({
        steps: [expect.objectContaining({ key: "one" })],
        endings: [expect.objectContaining({ key: "thanks" })],
        computed: [expect.objectContaining({ key: "deposit" })],
        settings: expect.objectContaining({ hiddenFieldPolicy: "drop" }),
        fields: expect.arrayContaining([
          expect.objectContaining({
            key: "amount",
            visibleIf: { all: [{ field: "email", operator: "exists" }] },
          }),
        ]),
      }),
    );
  });

  it("forwards the body an untouched draft produces, including empty logic sections", async () => {
    // Route-forwarding pin, not proof of the P0: the service is mocked here, so this would pass on the parent too
    // (the refusal lived in `validateEndings`). What it holds is the wire half — `[]` reaches the service unchanged
    // rather than being stripped by the body schema. The service-level P0 tests are the behavioural proof.
    const res = await harness.app.request(`/${FORM_ID}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Legacy",
        description: null,
        fields: [{ key: "email", type: "email", label: "Email" }],
        settings: {},
        steps: [],
        endings: [],
        computed: [],
        logicTests: [],
      }),
    });
    expect(res.status).toBe(200);
    expect(harness.forms.update).toHaveBeenCalledWith(
      "org-1",
      FORM_ID,
      expect.objectContaining({ steps: [], endings: [], computed: [], logicTests: [] }),
    );
  });

  it("refuses a truncated export instead of shipping a partial file", async () => {
    harness.submissions.exportCsv.mockResolvedValueOnce({
      csv: "",
      truncated: true,
      rowCount: 10_000,
      cap: 10_000,
    });

    const res = await harness.app.request(`/${FORM_ID}/submissions.csv`);
    expect(res.status).toBe(413);
    const body = (await res.json()) as { error: string; cap: number; hint: string };
    expect(body.cap).toBe(10_000);
    expect(body.error).toContain("row cap");
    expect(body.hint).toContain("Narrow");
  });
});
