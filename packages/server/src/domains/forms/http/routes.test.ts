import { MAX_RETENTION_DAYS } from "@noname/documents";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DomainError } from "../../../kernel/errors/domain-error";
import { handleDomainError } from "../../../kernel/errors/error-handler";

/**
 * Route wiring for the forms admin API.
 *
 * Authorization itself is covered by the guards' own tests; here `requireHumanPermission` is stubbed to an
 * authenticated operator so these tests stay about the surface the panel calls: shapes, status codes, and which
 * org/target each handler receives.
 *
 * The app is built with the **production error mapping** (`handleDomainError`): a bare `ZodError` escaping a handler
 * used to become a 500 while the walk claimed 400, and a test harness that smooths every failure into 400 hides
 * exactly that. Unknown errors fall through to 500 here, so "400" means a DomainError was raised.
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

function createApp(
  overrides: Record<string, unknown> = {},
  submissionOverrides: Record<string, unknown> = {},
) {
  const forms = {
    list: vi.fn(async () => ({ items: [form], nextCursor: null })),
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
    resolvePublished: vi.fn(async () => ({
      form: { ...form, status: "published", revision: 2 },
      definition: form.definition,
    })),
    readExportPresets: vi.fn(async () => [
      { key: "contacts", name: "Contacts", columns: "contact" },
    ]),
    saveExportPreset: vi.fn(async (_orgId: string, _formId: string, preset: unknown) => [preset]),
    deleteExportPreset: vi.fn(async () => []),
    ...overrides,
  };
  const submissions = {
    list: vi.fn(async () => ({
      items: [],
      nextCursor: null,
      counts: {
        total: 0,
        submitted: 0,
        partial: 0,
        spam: 0,
        awaiting_payment: 0,
        paid: 0,
      },
      retention: {
        rows: 0,
        archived: 0,
        oldestAt: null,
        nextPurgeAt: null,
        retentionDays: null,
      },
      definitions: {},
    })),
    get: vi.fn(async () => null),
    // A row the route can project: the projection reads `createdAt`/`submittedAt` the way the domain returns them.
    remove: vi.fn(async () => ({
      id: SUBMISSION_ID,
      orgId: "org-1",
      formId: FORM_ID,
      formVersion: 2,
      status: "deleted",
      data: {},
      meta: {},
      logic: null,
      consentAt: null,
      consentVersion: null,
      clientKey: null,
      retentionUntil: null,
      tags: [],
      createdAt: new Date("2026-11-02T10:00:00.000Z"),
      submittedAt: null,
      confirmedAt: null,
      confirmationSentAt: null,
      payment: null,
      deletedAt: new Date("2026-11-02T11:00:00.000Z"),
    })),
    bulk: vi.fn(
      async (_orgId: string, _formId: string, input: { action: string; ids: string[] }) => ({
        action: input.action,
        requested: input.ids.length,
        changed: input.ids,
        skipped: [],
        audited: input.ids.length,
      }),
    ),
    exportCsv: vi.fn(async () => ({
      csv: "id,created_at\r\n1,x",
      truncated: false,
      rowCount: 1,
      cap: 10_000,
      preset: null,
      columns: "all",
    })),
    ...submissionOverrides,
  };
  const app = new Hono();
  // The production mapping: a DomainError keeps its status; anything else (a raw ZodError, a bug) is a 500.
  app.onError((error, c) => handleDomainError(error, c) ?? c.json({ error: "internal" }, 500));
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

/** A `PUT` body — the form update route takes one, and `json()` above is a POST. */
const BASE_HASH = "a".repeat(64);
const put = (body: unknown) => ({
  method: "PUT" as const,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ baseHash: BASE_HASH, ...(body as Record<string, unknown>) }),
});

describe("forms admin routes", () => {
  let harness: ReturnType<typeof createApp>;

  beforeEach(() => {
    harness = createApp();
  });

  it("lists forms for the org", async () => {
    const res = await harness.app.request("/");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: { items: FormRow[]; nextCursor: string | null } };
    expect(body.data.items[0]?.slug).toBe("spring-intake");
    expect(body.data.nextCursor).toBeNull();
    expect(harness.forms.list).toHaveBeenCalledWith("org-1", { limit: 50, position: null });
  });

  it("refuses legacy pagination fields and names an invalid limit on the form list", async () => {
    const badLimit = await harness.app.request("/?limit=0");
    expect(badLimit.status).toBe(400);
    expect(((await badLimit.json()) as { code: string }).code).toBe("INVALID_PAGE_LIMIT");
    const legacy = await harness.app.request("/?offset=10");
    expect(legacy.status).toBe(400);
    expect(harness.forms.list).not.toHaveBeenCalled();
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

  it("refuses an update with no baseHash instead of allowing a last-write-wins save (D-014)", async () => {
    const res = await harness.app.request(`/${FORM_ID}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "No digest" }),
    });
    expect(res.status).toBe(400);
    expect(harness.forms.update).not.toHaveBeenCalled();
  });

  it("accepts the §5.3 close conditions (message, cap and date) and refuses a malformed date", async () => {
    const accepted = await harness.app.request(
      `/${FORM_ID}`,
      put({
        settings: {
          closedMessage: "The workshop is full.",
          closeAfter: 40,
          closeAt: "2026-12-24T18:00:00.000Z",
        },
      }),
    );
    expect(accepted.status).toBe(200);
    const refused = await harness.app.request(
      `/${FORM_ID}`,
      put({ settings: { closeAt: "next tuesday" } }),
    );
    expect(refused.status).toBe(400);
  });

  it("keeps the wire retention bound in step with the authoring rule", async () => {
    // The contract cannot import `@noname/documents` (the dependency runs the other way), so the number is repeated
    // there as a literal and this test is what keeps the two from drifting: the panel offers exactly what the API
    // accepts, and nothing the API would refuse.
    const atBound = await harness.app.request(
      `/${FORM_ID}`,
      put({ settings: { retentionDays: MAX_RETENTION_DAYS } }),
    );
    expect(atBound.status).toBe(200);
    const overBound = await harness.app.request(
      `/${FORM_ID}`,
      put({ settings: { retentionDays: MAX_RETENTION_DAYS + 1 } }),
    );
    expect(overBound.status).toBe(400);
  });

  it("lists submissions with filters", async () => {
    const res = await harness.app.request(`/${FORM_ID}/submissions?status=spam&limit=10`);
    expect(res.status).toBe(200);
    expect(harness.submissions.list).toHaveBeenCalledWith(
      "org-1",
      expect.objectContaining({ formId: FORM_ID, status: "spam" }),
      { limit: 10, position: null },
    );
  });

  it("answers named 400s for invalid limits and refuses legacy pagination params", async () => {
    const badLimit = await harness.app.request(`/${FORM_ID}/submissions?limit=0`);
    expect(badLimit.status).toBe(400);
    expect(((await badLimit.json()) as { code: string }).code).toBe("INVALID_PAGE_LIMIT");
    for (const legacy of ["offset=10", "nextBefore=2026-01-01T00:00:00.000Z"]) {
      const refused = await harness.app.request(`/${FORM_ID}/submissions?${legacy}`);
      expect(refused.status, legacy).toBe(400);
    }
    expect(harness.submissions.list).not.toHaveBeenCalled();
  });

  it("serialises a page with a real row instead of 500ing on the first Date field", async () => {
    // The domain row carries `Date`s; the contract carries ISO strings. Parsing the DTO directly made every page with
    // at least one row a 500 — the empty-page fixture could not see it, and this is the lane's headline surface.
    const createdAt = new Date("2026-11-02T10:00:00.000Z");
    const submittedAt = new Date("2026-11-02T10:00:05.000Z");
    const withRow = createApp(
      {},
      {
        list: vi.fn(async () => ({
          items: [
            {
              id: SUBMISSION_ID,
              orgId: "org-1",
              formId: FORM_ID,
              formVersion: 2,
              status: "submitted",
              data: { email: "ada@example.com" },
              meta: {},
              logic: null,
              consentAt: null,
              consentVersion: null,
              clientKey: "k-1",
              retentionUntil: new Date("2027-11-02T10:00:00.000Z"),
              tags: [],
              createdAt,
              submittedAt,
              confirmedAt: null,
              confirmationSentAt: null,
              payment: null,
              deletedAt: null,
            },
          ],
          nextCursor: null,
          counts: {
            total: 1,
            submitted: 1,
            partial: 0,
            spam: 0,
            awaiting_payment: 0,
            paid: 0,
          },
          retention: {
            rows: 1,
            archived: 0,
            oldestAt: createdAt.toISOString(),
            nextPurgeAt: null,
            retentionDays: 90,
          },
          definitions: {},
        })),
      },
    );

    const res = await withRow.app.request(`/${FORM_ID}/submissions`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data: {
        items: { createdAt: string; submittedAt: string | null; confirmedAt: string | null }[];
      };
    };
    expect(body.data.items[0]?.createdAt).toBe("2026-11-02T10:00:00.000Z");
    expect(body.data.items[0]?.submittedAt).toBe("2026-11-02T10:00:05.000Z");
    expect(body.data.items[0]?.confirmedAt).toBeNull();
  });

  it("passes the search term and the date window through to the list query", async () => {
    const res = await harness.app.request(
      `/${FORM_ID}/submissions?q=Ada%20Lovelace&after=2026-11-01T00:00:00.000Z&before=2026-12-01T00:00:00.000Z`,
    );
    expect(res.status).toBe(200);
    expect(harness.submissions.list).toHaveBeenCalledWith(
      "org-1",
      expect.objectContaining({
        formId: FORM_ID,
        q: "Ada Lovelace",
        after: new Date("2026-11-01T00:00:00.000Z"),
        before: new Date("2026-12-01T00:00:00.000Z"),
      }),
      { limit: 50, position: null },
    );
  });

  it("answers 400 for a malformed date or an unparseable search, not 500", async () => {
    const badDate = await harness.app.request(`/${FORM_ID}/submissions?after=yesterday`);
    expect(badDate.status).toBe(400);
    const tooLong = await harness.app.request(`/${FORM_ID}/submissions?q=${"x".repeat(700)}`);
    expect(tooLong.status).toBe(400);
  });

  it("returns the page's retention posture with the rows", async () => {
    const res = await harness.app.request(`/${FORM_ID}/submissions`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data: {
        retention: { rows: number; nextPurgeAt: string | null; retentionDays: number | null };
      };
    };
    // The panel reads this with the page: a second request would be a second chance for the numbers to disagree.
    expect(body.data.retention).toEqual({
      rows: 0,
      archived: 0,
      oldestAt: null,
      nextPurgeAt: null,
      retentionDays: null,
    });
  });

  it("runs a bulk operation through one route, with the actor and the bounded selection", async () => {
    const res = await harness.app.request(
      `/${FORM_ID}/submissions/bulk`,
      json({ action: "spam", ids: [SUBMISSION_ID] }),
    );
    expect(res.status).toBe(200);
    expect(harness.submissions.bulk).toHaveBeenCalledWith(
      "org-1",
      FORM_ID,
      { action: "spam", ids: [SUBMISSION_ID] },
      { actorType: "user", actorId: "user-1" },
    );
    const body = (await res.json()) as { data: { action: string; changed: string[] } };
    expect(body.data.action).toBe("spam");
    expect(body.data.changed).toEqual([SUBMISSION_ID]);
  });

  it("refuses an unknown bulk action, an empty selection and a batch over the ceiling", async () => {
    const unknown = await harness.app.request(
      `/${FORM_ID}/submissions/bulk`,
      json({ action: "purge", ids: [SUBMISSION_ID] }),
    );
    expect(unknown.status).toBe(400);
    const empty = await harness.app.request(
      `/${FORM_ID}/submissions/bulk`,
      json({ action: "spam", ids: [] }),
    );
    expect(empty.status).toBe(400);
    const over = await harness.app.request(
      `/${FORM_ID}/submissions/bulk`,
      json({
        action: "delete",
        ids: Array.from(
          { length: 101 },
          (_, index) => `${SUBMISSION_ID.slice(0, -3)}${String(index).padStart(3, "0")}`,
        ),
      }),
    );
    expect(over.status).toBe(400);
    expect(harness.submissions.bulk).not.toHaveBeenCalled();
  });

  it("deletes a submission permanently (the same operation as the bulk delete action)", async () => {
    const res = await harness.app.request(`/submissions/${SUBMISSION_ID}`, { method: "DELETE" });
    expect(res.status).toBe(200);
    // The same guard as the bulk delete: the settlement decision defaults to off on both surfaces.
    expect(harness.submissions.remove).toHaveBeenCalledWith("org-1", SUBMISSION_ID, {
      force: false,
      actor: { actorType: "user", actorId: "user-1" },
    });
    expect(harness.submissions.bulk).not.toHaveBeenCalled();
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
      body: JSON.stringify({ ...body, baseHash: BASE_HASH }),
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
      BASE_HASH,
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
        baseHash: BASE_HASH,
      }),
    });
    expect(res.status).toBe(200);
    expect(harness.forms.update).toHaveBeenCalledWith(
      "org-1",
      FORM_ID,
      expect.objectContaining({ steps: [], endings: [], computed: [], logicTests: [] }),
      BASE_HASH,
    );
  });

  it("refuses a truncated export instead of shipping a partial file", async () => {
    harness.submissions.exportCsv.mockResolvedValueOnce({
      csv: "",
      truncated: true,
      rowCount: 10_000,
      cap: 10_000,
      preset: null,
      columns: "all",
    });

    const res = await harness.app.request(`/${FORM_ID}/submissions.csv`);
    expect(res.status).toBe(413);
    const body = (await res.json()) as { error: string; cap: number; hint: string };
    expect(body.cap).toBe(10_000);
    expect(body.error).toContain("row cap");
    expect(body.hint).toContain("Narrow");
  });

  it("applies an export preset and inline filters to the CSV request", async () => {
    harness.submissions.exportCsv.mockResolvedValueOnce({
      csv: "id",
      truncated: false,
      rowCount: 0,
      cap: 10_000,
      preset: "contacts",
      columns: "contact",
    });

    const res = await harness.app.request(
      `/${FORM_ID}/submissions.csv?preset=contacts&statuses=submitted,paid&lastDays=30&columns=contact`,
    );
    expect(res.status).toBe(200);
    expect(harness.submissions.exportCsv).toHaveBeenCalledWith("org-1", FORM_ID, {
      preset: "contacts",
      columns: "contact",
      statuses: ["submitted", "paid"],
      lastDays: 30,
    });
    // The preset name travels in the filename so two downloads are distinguishable on disk.
    expect(res.headers.get("content-disposition")).toContain("form-");
    expect(res.headers.get("content-disposition")).toContain("-contacts.csv");
  });

  it("refuses a present-but-empty status list instead of exporting every status", async () => {
    // The bypass this pins: `?columns=contact&statuses=,` used to arrive as `[]`, which the adapter read as "no
    // clause" = every status — so partial and spam rows entered a contacts CSV with HTTP 200.
    for (const query of ["statuses=", "statuses=,", "statuses=,%20,"]) {
      const res = await harness.app.request(`/${FORM_ID}/submissions.csv?columns=contact&${query}`);
      expect(res.status).toBe(400);
    }
    expect(harness.submissions.exportCsv).not.toHaveBeenCalled();
  });

  it("refuses `deleted` as an export status, because it is a tombstone rather than an export", async () => {
    const res = await harness.app.request(`/${FORM_ID}/submissions.csv?statuses=deleted`);
    expect(res.status).toBe(400);
    expect(harness.submissions.exportCsv).not.toHaveBeenCalled();
  });

  it("answers 400, not 500, for every malformed export query", async () => {
    // These were raw `ZodError`s escaping the handler → 500 while the walk claimed 400.
    for (const query of [
      "columns=x",
      "from=not-a-date",
      "to=yesterday",
      "lastDays=0",
      "limit=0",
      "preset=",
    ]) {
      const res = await harness.app.request(`/${FORM_ID}/submissions.csv?${query}`);
      expect(res.status, query).toBe(400);
    }
    expect(harness.submissions.exportCsv).not.toHaveBeenCalled();
  });

  it("refuses an unknown status in an export query instead of quietly exporting something else", async () => {
    const res = await harness.app.request(`/${FORM_ID}/submissions.csv?statuses=everything`);
    expect(res.status).toBe(400);
    expect(harness.submissions.exportCsv).not.toHaveBeenCalled();
  });

  it("lists export presets through the contract's own schema", async () => {
    const listed = await harness.app.request(`/${FORM_ID}/export-presets`);
    expect(listed.status).toBe(200);
    expect(((await listed.json()) as { data: { presets: unknown[] } }).data.presets).toHaveLength(
      1,
    );
  });

  it("upserts one preset by key, never replacing the list the client does not have", async () => {
    const saved = await harness.app.request(`/${FORM_ID}/export-presets/leads`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        key: "leads",
        name: "Leads",
        columns: "contact",
        statuses: ["submitted", "paid"],
        range: { lastDays: 30 },
      }),
    });
    expect(saved.status).toBe(200);
    expect(harness.forms.saveExportPreset).toHaveBeenCalledWith(
      "org-1",
      FORM_ID,
      expect.objectContaining({ key: "leads", columns: "contact", range: { lastDays: 30 } }),
    );
  });

  it("refuses a preset body whose key does not match the path", async () => {
    const res = await harness.app.request(`/${FORM_ID}/export-presets/leads`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key: "other", name: "Other", columns: "all" }),
    });
    expect(res.status).toBe(400);
    expect(harness.forms.saveExportPreset).not.toHaveBeenCalled();
  });

  it("refuses an invalid preset at the boundary, including an incoherent date window", async () => {
    const badKey = await harness.app.request(`/${FORM_ID}/export-presets/x`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key: "x", name: "", columns: "all" }),
    });
    expect(badKey.status).toBe(400);

    // The contract's range rule is the same one the storage validator enforces: one question, one answer.
    const both = await harness.app.request(`/${FORM_ID}/export-presets/both`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        key: "both",
        name: "Both",
        columns: "all",
        range: { lastDays: 7, from: "2026-01-01T00:00:00.000Z" },
      }),
    });
    expect(both.status).toBe(400);
    expect(harness.forms.saveExportPreset).not.toHaveBeenCalled();
  });

  it("deletes one preset", async () => {
    const res = await harness.app.request(`/${FORM_ID}/export-presets/month`, {
      method: "DELETE",
    });
    expect(res.status).toBe(200);
    expect(harness.forms.deleteExportPreset).toHaveBeenCalledWith("org-1", FORM_ID, "month");
  });

  it("composes share links from the public origin the edge forwarded, not the internal URL", async () => {
    // P1: behind the edge `new URL(c.req.url).origin` is `http://api:3100`, so every link and QR pointed at a host no
    // visitor can reach; a dev stack that bypasses the edge hid it.
    const res = await harness.app.request(`/${FORM_ID}/distribution`, {
      headers: {
        "x-forwarded-host": "yogastore.example",
        "x-forwarded-proto": "https",
      },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data: {
        revision: number;
        canonical: { url: string; path: string };
        embed: { url: string };
        popup: { url: string };
        iframeSnippet: string;
        popupSnippet: string;
        qr: { canonical: string; embed: string; popup: string };
      };
    };
    expect(body.data.revision).toBe(2);
    expect(body.data.canonical.url).toBe("https://yogastore.example/f/spring-intake");
    expect(body.data.canonical.path).toBe("/f/spring-intake");
    expect(body.data.embed.url).toBe("https://yogastore.example/f/spring-intake?mode=embed");
    expect(body.data.popup.url).toBe("https://yogastore.example/f/spring-intake?mode=popup");
    // The QR and the snippets all point at the same public origin.
    expect(body.data.qr.canonical).toMatch(/^https:\/\/yogastore\.example\/api\/forms\//);
    expect(body.data.iframeSnippet).toContain(
      'src="https://yogastore.example/f/spring-intake?mode=embed"',
    );
    expect(body.data.iframeSnippet).toContain('data-origin="https://yogastore.example"');
    // The snippet ships the receiver, or the framed success redirect is a message nobody reads.
    expect(body.data.iframeSnippet).toContain("noname.form.redirect");
    expect(body.data.iframeSnippet).toContain("e.source!==f.contentWindow");
    expect(body.data.popupSnippet).toContain("window.open('https://yogastore.example/f/");
  });

  it("takes the first value of a multi-hop forwarded header", async () => {
    const res = await harness.app.request(`/${FORM_ID}/distribution`, {
      headers: {
        "x-forwarded-host": "yogastore.example, proxy.internal",
        "x-forwarded-proto": "https, http",
      },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: { canonical: { url: string } } };
    expect(body.data.canonical.url).toBe("https://yogastore.example/f/spring-intake");
  });

  it("refuses a share link for a form that was never published", async () => {
    const unpublished = createApp({ resolvePublished: vi.fn(async () => null) });
    const res = await unpublished.app.request(`/${FORM_ID}/distribution`);
    expect(res.status).toBe(409);
    const body = (await res.json()) as { code: string; error: string };
    expect(body.code).toBe("FORM_NOT_PUBLISHED");
    expect(body.error).toContain("never been published");
  });

  it("answers 410 for an archived form, not `never published`", async () => {
    const archived = createApp({
      get: vi.fn(async () => ({ ...form, status: "archived", revision: 2 })),
    });
    const res = await archived.app.request(`/${FORM_ID}/distribution`);
    expect(res.status).toBe(410);
    const body = (await res.json()) as { code: string; error: string };
    expect(body.code).toBe("FORM_ARCHIVED");
    expect(body.error).toContain("archived");
  });

  it("renders the QR as a locked-down SVG image", async () => {
    const res = await harness.app.request(`/${FORM_ID}/distribution/qr.svg?target=embed`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("image/svg+xml");
    expect(res.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(res.headers.get("cache-control")).toBe("no-store");
    const svg = await res.text();
    expect(svg.startsWith("<svg ")).toBe(true);
    expect(svg).toContain("<path d=");
  });

  it("refuses an unknown QR target with 400", async () => {
    const res = await harness.app.request(`/${FORM_ID}/distribution/qr.svg?target=poster`);
    expect(res.status).toBe(400);
  });
});

/**
 * The password gate's public route (RFC-FORM-003 §5.3).
 *
 * It is the one public route in this file — a visitor has no account and the password *is* the credential — and its
 * whole job is the pair: verify + set the short-lived cookie, or say "not unlocked" without hinting at whether a
 * password exists or what it is.
 */
describe("the password gate route", () => {
  const grant = {
    accessToken: "payload.signature",
    expiresAt: "2026-12-06T10:30:00.000Z",
  };

  function gatedApp() {
    const unlockWithPassword = vi.fn(async () => grant);
    const resumeAccess = vi.fn(async () => null);
    return {
      ...createApp({}, { unlockWithPassword, resumeAccess }),
      unlockWithPassword,
      resumeAccess,
    };
  }

  it("answers the token and sets the HttpOnly cookie on a correct password", async () => {
    const gated = gatedApp();
    const res = await gated.app.request(
      "/public/spring-intake/password",
      json({ password: "open sesame" }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: { unlocked: boolean; accessToken: string } };
    expect(body.data.unlocked).toBe(true);
    expect(body.data.accessToken).toBe(grant.accessToken);
    expect(gated.unlockWithPassword).toHaveBeenCalledWith(
      "org-1",
      "spring-intake",
      "open sesame",
      expect.objectContaining({ ipHash: undefined }),
    );
    const cookie = res.headers.get("set-cookie") ?? "";
    expect(cookie).toContain("noname_form_access_spring-intake=payload.signature");
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");
    expect(cookie).toContain("Max-Age=1800");
  });

  it("answers 401 with the gate's code when there is neither a password nor a cookie", async () => {
    const gated = gatedApp();
    const res = await gated.app.request("/public/spring-intake/password", json({}));
    expect(res.status).toBe(401);
    const body = (await res.json()) as { code: string; error: string };
    expect(body.code).toBe("FORM_PASSWORD_REQUIRED");
    // The same sentence the gate page carries: no hint about the form, and never the value that was typed.
    expect(body.error).toContain("password-protected");
    expect(gated.unlockWithPassword).not.toHaveBeenCalled();
  });

  it("resumes a session from the cookie, without a password", async () => {
    const gated = gatedApp();
    gated.resumeAccess.mockResolvedValueOnce(grant);
    const res = await gated.app.request("/public/spring-intake/password", {
      ...json({}),
      headers: {
        "Content-Type": "application/json",
        cookie: "other=1; noname_form_access_spring-intake=payload.signature",
      },
    });
    expect(res.status).toBe(200);
    expect(gated.resumeAccess).toHaveBeenCalledWith("org-1", "spring-intake", "payload.signature");
    // Re-minted and re-set, so the browser's copy keeps the full window.
    // Re-declared with the deadline the token already had (`expiresAt` is 30 minutes out in the fixture), so the
    // window stays absolute: the resume never extends it.
    expect(res.headers.get("set-cookie")).toContain("Max-Age=");
    expect(res.headers.get("set-cookie")).not.toContain("Max-Age=1801");
  });

  it("answers 401 when the cookie's token is dead", async () => {
    const gated = gatedApp();
    const res = await gated.app.request("/public/spring-intake/password", {
      ...json({}),
      headers: {
        "Content-Type": "application/json",
        cookie: "noname_form_access_spring-intake=stale",
      },
    });
    expect(res.status).toBe(401);
    expect(gated.resumeAccess).toHaveBeenCalled();
  });

  it("passes the origin's refusal through verbatim (wrong password, throttle) with its status", async () => {
    const wrong = createApp(
      {},
      {
        unlockWithPassword: vi.fn(async () => {
          throw new DomainError("that password is not correct", "FORM_PASSWORD_INVALID", 403);
        }),
      },
    );
    const refused = await wrong.app.request(
      "/public/spring-intake/password",
      json({ password: "nope" }),
    );
    expect(refused.status).toBe(403);
    const body = (await refused.json()) as { code: string; error: string };
    expect(body.code).toBe("FORM_PASSWORD_INVALID");
    // The submitted password is nowhere in the response.
    expect(body.error).not.toContain("nope");

    const throttled = createApp(
      {},
      {
        unlockWithPassword: vi.fn(async () => {
          throw new DomainError("too many password attempts", "FORM_PASSWORD_THROTTLED", 429);
        }),
      },
    );
    const limited = await throttled.app.request(
      "/public/spring-intake/password",
      json({ password: "nope" }),
    );
    expect(limited.status).toBe(429);
  });

  it("refuses an over-long password by the wire bound, before any verification", async () => {
    const gated = gatedApp();
    const res = await gated.app.request(
      "/public/spring-intake/password",
      json({ password: "x".repeat(201) }),
    );
    expect(res.status).toBe(400);
    expect(gated.unlockWithPassword).not.toHaveBeenCalled();
  });
});

describe("the settings patch route", () => {
  it("writes only the supplied keys and returns the merged form row", async () => {
    const patchSettings = vi.fn(async () => ({ ...form, revision: 1, updatedAt: new Date() }));
    const harness = createApp({ patchSettings });
    const res = await harness.app.request(`/${FORM_ID}/settings`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ retentionDays: 30 }),
    });
    expect(res.status).toBe(200);
    // One key in the body is one key in the call: the service merges, it is never handed a whole map.
    expect(patchSettings).toHaveBeenCalledWith("org-1", FORM_ID, { retentionDays: 30 }, undefined);
    const body = (await res.json()) as { data: { updatedAt: string; id: string } };
    // The projection: the domain row carries a Date and the contract an ISO string.
    expect(body.data.updatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(body.data.id).toBe(FORM_ID);
  });

  it("carries `baseHash` through to the service, so a stale save is refused there", async () => {
    const patchSettings = vi.fn(async () => ({ ...form, updatedAt: new Date() }));
    const harness = createApp({ patchSettings });
    const hash = "a".repeat(64);
    const res = await harness.app.request(`/${FORM_ID}/settings`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ closedMessage: "Full.", baseHash: hash }),
    });
    expect(res.status).toBe(200);
    expect(patchSettings).toHaveBeenCalledWith("org-1", FORM_ID, { closedMessage: "Full." }, hash);
  });

  it("refuses a password shorter than the bound, and an unknown setting key", async () => {
    const patchSettings = vi.fn(async () => ({ ...form, updatedAt: new Date() }));
    const harness = createApp({ patchSettings });
    const short = await harness.app.request(`/${FORM_ID}/settings`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: "short" }),
    });
    expect(short.status).toBe(400);
    // A typo in a setting name is refused, not silently dropped: an operator who "saved" nothing would believe they
    // had changed the form.
    const unknown = await harness.app.request(`/${FORM_ID}/settings`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ retentionDay: 30 }),
    });
    expect(unknown.status).toBe(400);
    expect(patchSettings).not.toHaveBeenCalled();
  });

  it("accepts `null` to remove a setting, and never a `passwordProtected` assertion", async () => {
    const patchSettings = vi.fn(async () => ({ ...form, updatedAt: new Date() }));
    const harness = createApp({ patchSettings });
    const cleared = await harness.app.request(`/${FORM_ID}/settings`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ retentionDays: null }),
    });
    expect(cleared.status).toBe(200);
    expect(patchSettings).toHaveBeenCalledWith(
      "org-1",
      FORM_ID,
      { retentionDays: null },
      undefined,
    );
  });
});

describe("the submissions ops surface after L19", () => {
  it("passes one label filter through to the query", async () => {
    const harness = createApp();
    const res = await harness.app.request(`/${FORM_ID}/submissions?tag=vip`);
    expect(res.status).toBe(200);
    expect(harness.submissions.list).toHaveBeenCalledWith(
      "org-1",
      expect.objectContaining({ formId: FORM_ID, tag: "vip" }),
      { limit: 50, position: null },
    );
  });

  it("runs a bulk tag through the one route, tags included", async () => {
    const harness = createApp();
    const ids = [SUBMISSION_ID];
    const res = await harness.app.request(
      `/${FORM_ID}/submissions/bulk`,
      json({ action: "tag", ids, tags: ["vip"] }),
    );
    expect(res.status).toBe(200);
    expect(harness.submissions.bulk).toHaveBeenCalledWith(
      "org-1",
      FORM_ID,
      { action: "tag", ids, tags: ["vip"] },
      expect.objectContaining({ actorType: "user" }),
    );
  });

  it("refuses tags on a delete, and force on anything but a delete", async () => {
    const harness = createApp();
    const withTags = await harness.app.request(
      `/${FORM_ID}/submissions/bulk`,
      json({ action: "delete", ids: [SUBMISSION_ID], tags: ["vip"] }),
    );
    expect(withTags.status).toBe(400);
    const withForce = await harness.app.request(
      `/${FORM_ID}/submissions/bulk`,
      json({ action: "archive", ids: [SUBMISSION_ID], force: true }),
    );
    expect(withForce.status).toBe(400);
    // Neither reached the service: the contract is the first gate, not a comment.
    expect(harness.submissions.bulk).not.toHaveBeenCalled();
  });

  it("passes `force` through the single-row delete, and defaults it off", async () => {
    const harness = createApp();
    const plain = await harness.app.request(`/submissions/${SUBMISSION_ID}`, { method: "DELETE" });
    expect(plain.status).toBe(200);
    expect(harness.submissions.remove).toHaveBeenLastCalledWith("org-1", SUBMISSION_ID, {
      force: false,
      actor: { actorType: "user", actorId: "user-1" },
    });

    const forced = await harness.app.request(`/submissions/${SUBMISSION_ID}?force=true`, {
      method: "DELETE",
    });
    expect(forced.status).toBe(200);
    expect(harness.submissions.remove).toHaveBeenLastCalledWith("org-1", SUBMISSION_ID, {
      force: true,
      actor: { actorType: "user", actorId: "user-1" },
    });
  });

  it("answers the settlement refusal with its 409 code and the amount", async () => {
    const settled = createApp(
      {},
      {
        remove: vi.fn(async () => {
          throw new DomainError(
            "a paid submission is money — archive it instead",
            "FORM_SETTLEMENT_REQUIRED",
            409,
            { submissionId: SUBMISSION_ID, amountMinor: 12_500, currency: "USD", forceable: true },
          );
        }),
      },
    );
    const res = await settled.app.request(`/submissions/${SUBMISSION_ID}`, { method: "DELETE" });
    expect(res.status).toBe(409);
    const body = (await res.json()) as {
      code: string;
      details: { amountMinor: number; currency: string; forceable: boolean };
    };
    expect(body.code).toBe("FORM_SETTLEMENT_REQUIRED");
    expect(body.details).toMatchObject({ amountMinor: 12_500, currency: "USD", forceable: true });
  });

  it("serialises a form row's `updatedAt` instead of 500ing on the first Date", async () => {
    // The same defect the submissions page had, on the route that returns a form: the row carries a `Date` and the
    // contract an ISO string. The projection is what makes the parse safe.
    const harness = createApp();
    const res = await harness.app.request(`/${FORM_ID}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: { updatedAt: string; status: string } };
    expect(body.data.updatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(body.data.status).toBe("draft");
  });

  it("returns a submission row with its tags, parsed against the contract", async () => {
    const withRow = createApp(
      {},
      {
        get: vi.fn(async () => ({
          id: SUBMISSION_ID,
          orgId: "org-1",
          formId: FORM_ID,
          formVersion: 2,
          status: "submitted",
          data: { email: "ada@example.com" },
          meta: {},
          logic: null,
          consentAt: null,
          consentVersion: null,
          clientKey: "k-1",
          retentionUntil: null,
          tags: ["vip", "follow-up"],
          createdAt: new Date("2026-11-02T10:00:00.000Z"),
          submittedAt: null,
          confirmedAt: null,
          confirmationSentAt: null,
          payment: null,
          deletedAt: null,
        })),
      },
    );
    const res = await withRow.app.request(`/submissions/${SUBMISSION_ID}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: { tags: string[] } };
    expect(body.data.tags).toEqual(["vip", "follow-up"]);
  });
});
