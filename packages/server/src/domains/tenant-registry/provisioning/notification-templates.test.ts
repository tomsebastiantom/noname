import {
  NOTIFICATION_EMAIL_CONTENT_TYPE,
  notificationEmailContentType,
  welcomeNotificationTemplate,
} from "@noname/notification-defaults";
import { describe, expect, it, vi } from "vitest";
import {
  createNotificationTemplatesEnsurer,
  repairNotificationTemplates,
} from "./notification-templates";

type StoredRow = {
  id: string;
  orgId: string;
  type: string;
  status: "draft" | "published" | "archived";
  revision: number;
  data: Record<string, unknown>;
};

/**
 * The provisioning step is tested against the same content-service operations the real composition
 * injects. The fake keeps rows in memory so "re-run is a no-op" and "tenant-edited copy survives" are
 * visible as write counts and stored data, not just a boolean.
 */
function contentHarness(initial: StoredRow[] = []) {
  const types = new Map<string, { schema: unknown }>();
  const rows = [...initial];
  const getContentType = vi.fn(async (orgId: string, name: string) => {
    const found = types.get(`${orgId}:${name}`);
    return found ? { id: "ct-1", orgId, name, schema: found.schema } : null;
  });
  const createContentType = vi.fn(async (orgId: string, name: string, schema: unknown) => {
    types.set(`${orgId}:${name}`, { schema });
    return { id: "ct-1", orgId, name, schema };
  });
  const findByType = vi.fn(async (_orgId: string, type: string) =>
    rows.filter((row) => row.type === type),
  );
  const createContent = vi.fn(
    async (orgId: string, type: string, data: Record<string, unknown>) => {
      const row: StoredRow = {
        id: `doc-${rows.length + 1}`,
        orgId,
        type,
        status: "draft",
        revision: 1,
        data: { ...data },
      };
      rows.push(row);
      return row;
    },
  );
  const publish = vi.fn(async (_orgId: string, _type: string, id: string) => {
    const row = rows.find((candidate) => candidate.id === id);
    if (!row) throw new Error(`missing row ${id}`);
    row.status = "published";
    row.revision += 1;
    return { entry: row, publishedLocales: ["en-US"], sharedPublished: true };
  });
  return {
    types,
    rows,
    contentTypes: { get: getContentType, create: createContentType },
    content: { findByType, create: createContent, publish },
    getContentType,
    createContentType,
    findByType,
    createContent,
    publish,
  };
}

function ensurer(harness: ReturnType<typeof contentHarness>) {
  return createNotificationTemplatesEnsurer(
    harness.contentTypes as never,
    harness.content as never,
  );
}

function publishedWelcome(overrides: Partial<StoredRow> = {}): StoredRow {
  return {
    id: "welcome-doc",
    orgId: "org-1",
    type: NOTIFICATION_EMAIL_CONTENT_TYPE,
    status: "published",
    revision: 2,
    data: { ...welcomeNotificationTemplate },
    ...overrides,
  };
}

describe("notification template provisioning ensurer", () => {
  it("creates the shared content type and publishes the welcome template for a fresh tenant", async () => {
    const harness = contentHarness();

    const report = await ensurer(harness)("org-1");

    expect(report).toEqual({
      contentType: "created",
      welcome: "created",
      missing: [],
      conflicts: [],
    });
    expect(harness.createContentType).toHaveBeenCalledWith(
      "org-1",
      NOTIFICATION_EMAIL_CONTENT_TYPE,
      notificationEmailContentType,
    );
    expect(harness.createContent).toHaveBeenCalledWith(
      "org-1",
      NOTIFICATION_EMAIL_CONTENT_TYPE,
      welcomeNotificationTemplate,
    );
    expect(harness.publish).toHaveBeenCalledWith(
      "org-1",
      NOTIFICATION_EMAIL_CONTENT_TYPE,
      "doc-1",
      {
        all: true,
        expectedRevision: 1,
      },
    );
    expect(harness.rows[0]).toMatchObject({
      status: "published",
      data: welcomeNotificationTemplate,
    });
  });

  it("is a no-op on a rerun: no second content type, row, or publish", async () => {
    const harness = contentHarness();
    const ensure = ensurer(harness);
    await ensure("org-1");
    harness.createContentType.mockClear();
    harness.createContent.mockClear();
    harness.publish.mockClear();

    const report = await ensure("org-1");

    expect(report).toEqual({
      contentType: "present",
      welcome: "present",
      missing: [],
      conflicts: [],
    });
    expect(harness.createContentType).not.toHaveBeenCalled();
    expect(harness.createContent).not.toHaveBeenCalled();
    expect(harness.publish).not.toHaveBeenCalled();
  });

  it("preserves tenant-edited published copy and does not republish a published row", async () => {
    const edited = {
      template_key: "welcome",
      subject: "Bienvenue chez nous",
      spec: { root: "html", elements: { html: { type: "Html", props: {}, children: [] } } },
      category: "transactional",
    };
    const harness = contentHarness([
      publishedWelcome({
        data: edited,
        orgId: "org-1",
      }),
    ]);
    harness.types.set(`org-1:${NOTIFICATION_EMAIL_CONTENT_TYPE}`, {
      schema: notificationEmailContentType,
    });

    const report = await ensurer(harness)("org-1");

    expect(report).toEqual({
      contentType: "present",
      welcome: "present",
      missing: [],
      conflicts: [],
    });
    expect(harness.createContent).not.toHaveBeenCalled();
    expect(harness.publish).not.toHaveBeenCalled();
    expect(harness.rows[0]?.data).toEqual(edited);
  });

  it("publishes an existing draft as-is instead of overwriting it", async () => {
    const edited = {
      template_key: "welcome",
      subject: "Draft tenant copy",
      spec: welcomeNotificationTemplate.spec,
      category: "transactional",
    };
    const harness = contentHarness([
      publishedWelcome({
        status: "draft",
        data: edited,
      }),
    ]);
    harness.types.set(`org-1:${NOTIFICATION_EMAIL_CONTENT_TYPE}`, {
      schema: notificationEmailContentType,
    });

    const report = await ensurer(harness)("org-1");

    expect(report).toEqual({
      contentType: "present",
      welcome: "published",
      missing: [],
      conflicts: [],
    });
    expect(harness.createContent).not.toHaveBeenCalled();
    expect(harness.publish).toHaveBeenCalledWith(
      "org-1",
      NOTIFICATION_EMAIL_CONTENT_TYPE,
      "welcome-doc",
      { all: true, expectedRevision: 2 },
    );
    expect(harness.rows[0]).toMatchObject({ status: "published", data: edited });
  });

  it("reports an archived welcome template as an explicit conflict", async () => {
    const harness = contentHarness([publishedWelcome({ status: "archived" })]);
    harness.types.set(`org-1:${NOTIFICATION_EMAIL_CONTENT_TYPE}`, {
      schema: notificationEmailContentType,
    });

    const report = await ensurer(harness)("org-1");

    expect(report).toMatchObject({
      contentType: "present",
      welcome: "conflict",
      missing: ["welcome"],
    });
    expect(report.conflicts[0]).toContain("archived");
    expect(harness.createContent).not.toHaveBeenCalled();
    expect(harness.publish).not.toHaveBeenCalled();
  });
});

describe("notification template repair for existing tenants", () => {
  function repairStore(records: Record<string, { steps: Record<string, unknown> }>) {
    return {
      get: vi.fn(async (orgId: string) =>
        records[orgId] ? ({ orgId, ...records[orgId] } as never) : null,
      ),
      mergeStep: vi.fn(async (orgId: string, key: string, step: Record<string, unknown>) => {
        const record = records[orgId];
        if (!record) throw new Error("missing record");
        record.steps[key] = step;
        return { orgId, ...record } as never;
      }),
    };
  }

  it("ensures an existing tenant without templates, records the step once, and reruns as a no-op", async () => {
    const harness = contentHarness();
    const stores = repairStore({ "org-1": { steps: {} } });
    const deps = {
      tenants: [{ orgId: "org-1", slug: "acme" }],
      ensure: ensurer(harness),
      store: stores,
    };

    const first = await repairNotificationTemplates(deps);

    expect(first).toMatchObject({ examined: 1, ensured: 1, failed: 0, noRecord: 0 });
    expect(first.results[0]).toMatchObject({
      orgId: "org-1",
      ok: true,
      stepRecorded: true,
      report: { contentType: "created", welcome: "created" },
    });
    expect(stores.mergeStep).toHaveBeenCalledWith(
      "org-1",
      "notification_templates",
      expect.objectContaining({ status: "done" }),
    );
    expect(harness.rows[0]?.status).toBe("published");

    harness.createContentType.mockClear();
    harness.createContent.mockClear();
    harness.publish.mockClear();
    stores.mergeStep.mockClear();
    const second = await repairNotificationTemplates(deps);

    expect(second).toMatchObject({ examined: 1, ensured: 1, failed: 0 });
    expect(second.results[0]?.report).toMatchObject({
      contentType: "present",
      welcome: "present",
    });
    expect(harness.createContentType).not.toHaveBeenCalled();
    expect(harness.createContent).not.toHaveBeenCalled();
    expect(harness.publish).not.toHaveBeenCalled();
    // The repair still records its idempotent outcome for the console; no document writes happened.
    expect(stores.mergeStep).toHaveBeenCalledTimes(1);
  });

  it("repairs a tenant with no provisioning record but reports that the step could not be recorded", async () => {
    const harness = contentHarness();
    const stores = repairStore({});

    const summary = await repairNotificationTemplates({
      tenants: [{ orgId: "org-legacy", slug: "legacy" }],
      ensure: ensurer(harness),
      store: stores,
    });

    expect(summary).toMatchObject({ examined: 1, ensured: 1, noRecord: 1, failed: 0 });
    expect(summary.results[0]).toMatchObject({ ok: true, stepRecorded: false });
    expect(stores.mergeStep).not.toHaveBeenCalled();
    expect(harness.rows[0]?.status).toBe("published");
  });

  it("records a failed step when the template cannot be ensured", async () => {
    const stores = repairStore({ "org-1": { steps: {} } });
    const ensure = vi.fn(async () => {
      throw new Error("content store down");
    });

    const summary = await repairNotificationTemplates({
      tenants: [{ orgId: "org-1", slug: "acme" }],
      ensure,
      store: stores,
    });

    expect(summary).toMatchObject({ examined: 1, ensured: 0, failed: 1 });
    expect(summary.results[0]).toMatchObject({
      ok: false,
      error: "content store down",
      stepRecorded: true,
    });
    expect(stores.mergeStep).toHaveBeenCalledWith(
      "org-1",
      "notification_templates",
      expect.objectContaining({ status: "failed", error: "content store down" }),
    );
  });
});
