import {
  NOTIFICATION_EMAIL_CONTENT_TYPE,
  notificationEmailContentType,
  welcomeNotificationTemplate,
} from "@noname/notification-defaults";
import { describe, expect, it, vi } from "vitest";
import {
  NOTIFICATION_EMAIL_TEMPLATE_KEY_INDEX,
  NOTIFICATION_TEMPLATE_KEY_CONFLICT_REASON,
} from "../../../kernel/documents/notification-template-key";
import {
  createNotificationTemplatesEnsurer,
  type NotificationTemplateContent,
  repairNotificationTemplates,
} from "./notification-templates";

type StoredRow = {
  id: string;
  orgId: string;
  type: string;
  environment: "live" | "preview";
  status: "draft" | "published" | "archived";
  revision: number;
  data: Record<string, unknown>;
};

/**
 * The provisioning step is tested against the same content-service operations the real composition
 * injects. The fake keeps rows in memory (including preview rows) and pages live results, so
 * "re-run is a no-op", "tenant-edited copy survives", "preview copies are not duplicates" and
 * "welcome beyond the first page is found" are visible as write counts and stored data.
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
  const listEntriesPage = vi.fn(
    async (
      orgId: string,
      type: string,
      request: { limit: number; cursor: string | null; filter?: unknown },
    ) => {
      // Yield once so two unlocked callers would both observe the pre-create snapshot.
      await Promise.resolve();
      const live = rows.filter(
        (row) => row.orgId === orgId && row.type === type && row.environment === "live",
      );
      const start = request.cursor ? Number(request.cursor.replace("cursor-", "")) : 0;
      const items = live.slice(start, start + request.limit);
      const end = start + items.length;
      return {
        items,
        nextCursor: end < live.length ? `cursor-${end}` : null,
      };
    },
  );
  const createContent = vi.fn(
    async (orgId: string, type: string, data: Record<string, unknown>) => {
      await Promise.resolve();
      const row: StoredRow = {
        id: `doc-${rows.length + 1}`,
        orgId,
        type,
        environment: "live",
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
    content: { listEntriesPage, create: createContent, publish },
    getContentType,
    createContentType,
    listEntriesPage,
    createContent,
    publish,
  };
}

/** One-org serial transaction: the in-process stand-in for the Postgres advisory lock. */
function serialTransaction(content: NotificationTemplateContent) {
  const queues = new Map<string, Promise<unknown>>();
  return async <T>(
    orgId: string,
    work: (scoped: NotificationTemplateContent) => Promise<T>,
  ): Promise<T> => {
    const previous = queues.get(orgId) ?? Promise.resolve();
    const run = previous.then(() => work(content));
    queues.set(
      orgId,
      run.catch(() => undefined),
    );
    return run;
  };
}

function ensurer(harness: ReturnType<typeof contentHarness>) {
  return createNotificationTemplatesEnsurer(
    serialTransaction({
      contentTypes: harness.contentTypes as never,
      content: harness.content as never,
    }),
  );
}

function liveWelcome(overrides: Partial<StoredRow> = {}): StoredRow {
  return {
    id: "welcome-doc",
    orgId: "org-1",
    type: NOTIFICATION_EMAIL_CONTENT_TYPE,
    environment: "live",
    status: "published",
    revision: 2,
    data: { ...welcomeNotificationTemplate },
    ...overrides,
  };
}

function previewWelcome(): StoredRow {
  return liveWelcome({
    id: "welcome-preview",
    environment: "preview",
    status: "published",
  });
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

  it("is idempotent under two concurrent ensures for the same org", async () => {
    const harness = contentHarness();
    const ensure = ensurer(harness);

    const reports = await Promise.all([ensure("org-1"), ensure("org-1")]);

    expect(reports.map((report) => report.welcome).sort()).toEqual(["created", "present"]);
    expect(harness.createContent).toHaveBeenCalledTimes(1);
    expect(harness.publish).toHaveBeenCalledTimes(1);
    expect(
      harness.rows.filter(
        (row) =>
          row.environment === "live" &&
          row.type === NOTIFICATION_EMAIL_CONTENT_TYPE &&
          row.data.template_key === "welcome",
      ),
    ).toHaveLength(1);
  });

  it("ignores a preview copy of welcome when deciding what is live", async () => {
    const harness = contentHarness([previewWelcome()]);
    harness.types.set(`org-1:${NOTIFICATION_EMAIL_CONTENT_TYPE}`, {
      schema: notificationEmailContentType,
    });

    const report = await ensurer(harness)("org-1");

    expect(report).toEqual({
      contentType: "present",
      welcome: "created",
      missing: [],
      conflicts: [],
    });
    expect(harness.createContent).toHaveBeenCalledTimes(1);
    expect(
      harness.rows.filter(
        (row) => row.environment === "live" && row.data.template_key === "welcome",
      ),
    ).toHaveLength(1);
  });

  it("finds a welcome row beyond the first 200 live entries instead of duplicating it", async () => {
    const fillers: StoredRow[] = Array.from({ length: 205 }, (_, index) => ({
      id: `other-${index}`,
      orgId: "org-1",
      type: NOTIFICATION_EMAIL_CONTENT_TYPE,
      environment: "live",
      status: "published",
      revision: 1,
      data: {
        template_key: `other-${index}`,
        subject: "Other",
        spec: welcomeNotificationTemplate.spec,
        category: "operational",
      },
    }));
    const harness = contentHarness([...fillers, liveWelcome({ id: "welcome-late" })]);
    harness.types.set(`org-1:${NOTIFICATION_EMAIL_CONTENT_TYPE}`, {
      schema: notificationEmailContentType,
    });

    const report = await ensurer(harness)("org-1");

    expect(report.welcome).toBe("present");
    expect(harness.listEntriesPage.mock.calls.length).toBeGreaterThan(1);
    expect(harness.createContent).not.toHaveBeenCalled();
  });

  it("preserves tenant-edited published copy and does not republish a published row", async () => {
    const edited = {
      template_key: "welcome",
      subject: "Bienvenue chez nous",
      spec: { root: "html", elements: { html: { type: "Html", props: {}, children: [] } } },
      category: "transactional",
    };
    const harness = contentHarness([
      liveWelcome({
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

  it("matches a legacy tab/Unicode-whitespace welcome key instead of creating a second live row", async () => {
    const harness = contentHarness([
      liveWelcome({
        id: "welcome-legacy-whitespace",
        data: { ...welcomeNotificationTemplate, template_key: "\twelcome\u00a0" },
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
    expect(harness.rows).toHaveLength(1);
  });

  it("publishes an existing draft as-is instead of overwriting it", async () => {
    const edited = {
      template_key: "welcome",
      subject: "Draft tenant copy",
      spec: welcomeNotificationTemplate.spec,
      category: "transactional",
    };
    const harness = contentHarness([
      liveWelcome({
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

  it("reports duplicate live welcome rows as an explicit conflict", async () => {
    const harness = contentHarness([
      liveWelcome({ id: "welcome-a" }),
      liveWelcome({ id: "welcome-b" }),
    ]);
    harness.types.set(`org-1:${NOTIFICATION_EMAIL_CONTENT_TYPE}`, {
      schema: notificationEmailContentType,
    });

    const report = await ensurer(harness)("org-1");

    expect(report).toMatchObject({
      contentType: "present",
      welcome: "conflict",
      missing: ["welcome"],
    });
    expect(report.conflicts[0]).toContain("2 template rows");
    expect(harness.createContent).not.toHaveBeenCalled();
    expect(harness.publish).not.toHaveBeenCalled();
  });

  it("reports an archived welcome template as an explicit conflict", async () => {
    const harness = contentHarness([liveWelcome({ status: "archived" })]);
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

  it("ignores archived duplicate losers when one active published welcome remains", async () => {
    const harness = contentHarness([
      liveWelcome({ id: "welcome-active" }),
      liveWelcome({ id: "welcome-archived-loser", status: "archived" }),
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
    expect(harness.rows.find((row) => row.id === "welcome-archived-loser")?.status).toBe(
      "archived",
    );
  });

  it("ignores archived losers and publishes the one active draft", async () => {
    const harness = contentHarness([
      liveWelcome({ id: "welcome-draft", status: "draft", revision: 3 }),
      liveWelcome({ id: "welcome-archived-loser", status: "archived" }),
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
    expect(harness.publish).toHaveBeenCalledWith(
      "org-1",
      NOTIFICATION_EMAIL_CONTENT_TYPE,
      "welcome-draft",
      { all: true, expectedRevision: 3 },
    );
    expect(harness.rows.find((row) => row.id === "welcome-archived-loser")?.status).toBe(
      "archived",
    );
  });

  it("treats a concurrent content-type create conflict as present and still ensures welcome", async () => {
    const harness = contentHarness();
    harness.createContentType.mockRejectedValueOnce({ code: "CONFLICT" });

    const report = await ensurer(harness)("org-1");

    expect(report).toMatchObject({
      contentType: "present",
      welcome: "created",
    });
    expect(harness.createContent).toHaveBeenCalledTimes(1);
  });

  it("re-lists once after losing the welcome insert to a published winner and returns present", async () => {
    const harness = contentHarness();
    harness.types.set(`org-1:${NOTIFICATION_EMAIL_CONTENT_TYPE}`, {
      schema: notificationEmailContentType,
    });
    const winner = liveWelcome({
      id: "welcome-winner",
      status: "published",
      data: { ...welcomeNotificationTemplate, subject: "Published by a tenant editor" },
    });
    harness.createContent.mockImplementationOnce(async () => {
      // The winner committed outside the provisioning advisory lock after our first list.
      harness.rows.push(winner);
      harness.rows.push(liveWelcome({ id: "welcome-race-archived-loser", status: "archived" }));
      throw { cause: { code: "23505", constraint: NOTIFICATION_EMAIL_TEMPLATE_KEY_INDEX } };
    });

    const report = await ensurer(harness)("org-1");

    expect(report).toEqual({
      contentType: "present",
      welcome: "present",
      missing: [],
      conflicts: [],
    });
    expect(harness.listEntriesPage.mock.calls.length).toBeGreaterThan(1);
    expect(harness.createContent).toHaveBeenCalledTimes(1);
    expect(harness.publish).not.toHaveBeenCalled();
    expect(
      harness.rows.filter(
        (row) =>
          row.environment === "live" &&
          row.type === NOTIFICATION_EMAIL_CONTENT_TYPE &&
          row.data.template_key === "welcome" &&
          row.status !== "archived",
      ),
    ).toEqual([winner]);
    expect(harness.rows.find((row) => row.id === "welcome-race-archived-loser")?.status).toBe(
      "archived",
    );
  });

  it("publishes the concurrent draft winner after one re-list instead of duplicating it", async () => {
    const harness = contentHarness();
    harness.types.set(`org-1:${NOTIFICATION_EMAIL_CONTENT_TYPE}`, {
      schema: notificationEmailContentType,
    });
    const winner = liveWelcome({
      id: "welcome-race-draft",
      status: "draft",
      revision: 4,
      data: { ...welcomeNotificationTemplate, subject: "Raced tenant draft" },
    });
    harness.createContent.mockImplementationOnce(async () => {
      harness.rows.push(winner);
      throw {
        code: "CONFLICT",
        details: { reason: NOTIFICATION_TEMPLATE_KEY_CONFLICT_REASON },
      };
    });

    const report = await ensurer(harness)("org-1");

    expect(report).toEqual({
      contentType: "present",
      welcome: "published",
      missing: [],
      conflicts: [],
    });
    expect(harness.createContent).toHaveBeenCalledTimes(1);
    expect(harness.publish).toHaveBeenCalledWith(
      "org-1",
      NOTIFICATION_EMAIL_CONTENT_TYPE,
      "welcome-race-draft",
      { all: true, expectedRevision: 4 },
    );
    expect(harness.rows.filter((row) => row.id === "welcome-race-draft")).toHaveLength(1);
    expect(harness.rows.find((row) => row.id === "welcome-race-draft")).toMatchObject({
      status: "published",
      data: { subject: "Raced tenant draft" },
    });
  });

  it("reports an explicit conflict when the re-listed concurrent winner is archived", async () => {
    const harness = contentHarness();
    harness.types.set(`org-1:${NOTIFICATION_EMAIL_CONTENT_TYPE}`, {
      schema: notificationEmailContentType,
    });
    harness.createContent.mockImplementationOnce(async () => {
      harness.rows.push(liveWelcome({ id: "welcome-race-archived", status: "archived" }));
      throw { cause: { code: "23505", constraint: NOTIFICATION_EMAIL_TEMPLATE_KEY_INDEX } };
    });

    const report = await ensurer(harness)("org-1");

    expect(report).toMatchObject({
      contentType: "present",
      welcome: "conflict",
      missing: ["welcome"],
    });
    expect(report.conflicts[0]).toContain("archived");
    expect(harness.publish).not.toHaveBeenCalled();
    expect(harness.rows).toHaveLength(1);
  });

  it("reports a template-key conflict while publishing a draft as a conflict, not a thrown error", async () => {
    const harness = contentHarness([
      liveWelcome({ id: "welcome-draft", status: "draft", revision: 3 }),
    ]);
    harness.types.set(`org-1:${NOTIFICATION_EMAIL_CONTENT_TYPE}`, {
      schema: notificationEmailContentType,
    });
    harness.publish.mockRejectedValueOnce({
      code: "CONFLICT",
      details: { reason: NOTIFICATION_TEMPLATE_KEY_CONFLICT_REASON },
    });

    const report = await ensurer(harness)("org-1");

    expect(report).toMatchObject({
      contentType: "present",
      welcome: "conflict",
      missing: ["welcome"],
    });
    expect(report.conflicts[0]).toContain("while publishing");
    expect(harness.createContent).not.toHaveBeenCalled();
  });

  it("does not swallow a conflict from another constraint on template create", async () => {
    const harness = contentHarness();
    harness.types.set(`org-1:${NOTIFICATION_EMAIL_CONTENT_TYPE}`, {
      schema: notificationEmailContentType,
    });
    harness.createContent.mockRejectedValueOnce({
      code: "CONFLICT",
      details: { reason: "some_other_constraint" },
    });

    await expect(ensurer(harness)("org-1")).rejects.toMatchObject({ code: "CONFLICT" });
    expect(harness.listEntriesPage).toHaveBeenCalledTimes(1);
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

  it("reports archived duplicate losers left by the migration as ensured, not conflicted", async () => {
    const harness = contentHarness([
      liveWelcome({ id: "welcome-winner" }),
      liveWelcome({ id: "welcome-archived-loser", status: "archived" }),
    ]);
    harness.types.set(`org-1:${NOTIFICATION_EMAIL_CONTENT_TYPE}`, {
      schema: notificationEmailContentType,
    });
    const stores = repairStore({ "org-1": { steps: {} } });

    const summary = await repairNotificationTemplates({
      tenants: [{ orgId: "org-1", slug: "acme" }],
      ensure: ensurer(harness),
      store: stores,
    });

    expect(summary).toMatchObject({ examined: 1, ensured: 1, failed: 0 });
    expect(summary.results[0]).toMatchObject({
      ok: true,
      report: { contentType: "present", welcome: "present", missing: [], conflicts: [] },
    });
    expect(stores.mergeStep).toHaveBeenCalledWith(
      "org-1",
      "notification_templates",
      expect.objectContaining({ status: "done" }),
    );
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

  it("skips deleted, suspended, offboarding and platform directory rows", async () => {
    const ensure = vi.fn(async () => ({
      contentType: "created" as const,
      welcome: "created" as const,
      missing: [],
      conflicts: [],
    }));

    const summary = await repairNotificationTemplates({
      tenants: [
        { orgId: "org-active", slug: "active", status: "active" },
        { orgId: "org-suspended", slug: "suspended", status: "suspended" },
        { orgId: "org-deleted", slug: "deleted", status: "deleted" },
        { orgId: "org-offboarding", slug: "offboarding", status: "offboarding" },
        { orgId: "org-platform", slug: "platform", status: "active", isPlatform: true },
      ],
      ensure,
      store: repairStore({}),
    });

    expect(summary).toMatchObject({ examined: 1, skipped: 4, ensured: 1, failed: 0 });
    expect(ensure).toHaveBeenCalledTimes(1);
    expect(ensure).toHaveBeenCalledWith("org-active");
  });
});
