import { describe, expect, it } from "vitest";
import type { ContentPublicationSlice, DocumentDTO } from "../../../kernel/documents/ports";
import { ConflictError, ValidationError } from "../../../kernel/errors/domain-error";
import {
  composePublishedContent,
  computeContentPublicationSummary,
} from "../shared/content-publication";
import { createContentService } from "./content.service";

const ORG = "org-1";
const TYPE = "article";

const schema = {
  fields: [
    { key: "title", type: "text", required: true, isLocalizable: true, label: "Title" },
    { key: "body", type: "longText", required: false, isLocalizable: true, label: "Body" },
    { key: "price", type: "number", required: false, isLocalizable: false, label: "Price" },
    { key: "sku", type: "text", required: false, isLocalizable: false, label: "SKU" },
  ],
};

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/**
 * A stateful in-memory publication store with the same contract as the Postgres adapter:
 * document draft rows + `document_publications` slices, revision-checked atomic publish, and a
 * public read that composes only published slices through the shared pure helper.
 */
function createStore(initial: { locales?: string[]; defaultLocale?: string } = {}) {
  const rows = new Map<string, DocumentDTO>();
  const publications = new Map<string, ContentPublicationSlice[]>();
  const archiveOps: Array<{
    operation?: string;
    audit?: { actorId?: string; actorType?: string };
    payload?: { opType?: string; action?: string };
  }> = [];
  let locales = initial.locales ?? ["en-US", "fr-FR", "de-DE"];
  const defaultLocale = initial.defaultLocale ?? "en-US";
  let sequence = 0;
  const now = () => new Date("2026-12-16T00:00:00.000Z");

  const storage = {
    getTenantSettings: async () => ({
      id: "ts-1",
      orgId: ORG,
      slug: "yogastore",
      locales,
      defaultLocale,
      seo: {},
      integrations: {},
      auth: { providers: [], idpIds: {}, allowPassword: true },
      branding: {},
      extensions: [],
      publishableKey: null,
    }),
    findContentTypeByName: async (_orgId: string, name: string) =>
      name === TYPE
        ? {
            id: "ct-article",
            orgId: ORG,
            name: TYPE,
            schema,
            createdAt: now(),
            updatedAt: now(),
          }
        : null,
    findDocumentById: async (orgId: string, id: string) => {
      const row = rows.get(id);
      return row && row.orgId === orgId ? clone(row) : null;
    },
    findDocument: async () => null,
    findDocumentsByIds: async () => [],
    createDocument: async (input: {
      orgId: string;
      type: string;
      key: string;
      data: Record<string, unknown>;
      status?: DocumentDTO["status"];
      collectionId?: string | null;
      meta?: Record<string, unknown>;
    }) => {
      const id = `doc-${++sequence}`;
      const row: DocumentDTO = {
        id,
        orgId: input.orgId,
        type: input.type,
        key: input.key,
        version: 1,
        revision: 1,
        schemaVersion: 1,
        segment: "default",
        environment: "live",
        snapshotId: null,
        status: input.status ?? "draft",
        baseVersion: null,
        data: clone(input.data),
        meta: input.meta ?? {},
        collectionId: input.collectionId ?? null,
        createdAt: now(),
        updatedAt: now(),
      };
      rows.set(id, row);
      return clone(row);
    },
    updateDocument: async (
      orgId: string,
      id: string,
      data: Record<string, unknown>,
      meta?: Record<string, unknown>,
      collectionId?: string | null,
    ) => {
      const row = rows.get(id);
      if (!row || row.orgId !== orgId) throw new Error(`no row ${id}`);
      const next: DocumentDTO = {
        ...row,
        data: clone(data),
        meta: meta ?? row.meta,
        collectionId: collectionId !== undefined ? collectionId : row.collectionId,
        revision: (row.revision ?? 1) + 1,
        updatedAt: new Date(),
      };
      rows.set(id, next);
      return clone(next);
    },
    archiveDocument: async (
      orgId: string,
      id: string,
      _announce?: unknown,
      op?: (typeof archiveOps)[number],
    ) => {
      const row = rows.get(id);
      if (!row || row.orgId !== orgId) throw new Error(`no row ${id}`);
      const next: DocumentDTO = { ...row, status: "archived", updatedAt: new Date() };
      rows.set(id, next);
      if (op) archiveOps.push(op);
      return clone(next);
    },
    unarchiveDocument: async (orgId: string, id: string, op?: (typeof archiveOps)[number]) => {
      const row = rows.get(id);
      if (!row || row.orgId !== orgId) throw new Error(`no row ${id}`);
      const next: DocumentDTO = {
        ...row,
        status: "draft",
        revision: (row.revision ?? 1) + 1,
        updatedAt: new Date(),
      };
      rows.set(id, next);
      if (op) archiveOps.push(op);
      return clone(next);
    },
    listDocuments: async (orgId: string, filters: { type?: string } = {}) =>
      [...rows.values()]
        .filter((row) => row.orgId === orgId && (!filters.type || row.type === filters.type))
        .map(clone),
    countDocuments: async () => 0,
    findDocumentsBySearchText: async () => [],
    recordDocumentOp: async () => ({ serverVersion: 1 }),
    listContentPublications: async (orgId: string, documentIds: string[]) =>
      documentIds.flatMap((id) =>
        (publications.get(id) ?? [])
          .filter(() => rows.get(id)?.orgId === orgId)
          .map((slice) => ({
            ...clone(slice),
            publishedAt: new Date(slice.publishedAt),
          })),
      ),
    publishContentLocales: async (input: {
      orgId: string;
      documentId: string;
      documentType: string;
      expectedRevision: number;
      shared: Record<string, unknown>;
      locales: Array<{ locale: string; data: Record<string, unknown> }>;
      actorId?: string | null;
    }) => {
      const row = rows.get(input.documentId);
      if (!row || row.orgId !== input.orgId || row.type !== input.documentType) {
        throw new Error(`no row ${input.documentId}`);
      }
      if ((row.revision ?? 1) !== input.expectedRevision) {
        throw new ConflictError("stale publish", {
          documentId: input.documentId,
          expectedRevision: input.expectedRevision,
          currentRevision: row.revision ?? 1,
        });
      }
      const slices = publications.get(row.id) ?? [];
      const written: ContentPublicationSlice[] = [];
      const put = (scope: "shared" | "locale", locale: string, data: Record<string, unknown>) => {
        const slice: ContentPublicationSlice = {
          documentId: row.id,
          scope,
          locale,
          data: clone(data),
          sourceVersion: input.expectedRevision,
          publishedAt: new Date(),
          publishedBy: input.actorId ?? null,
        };
        const index = slices.findIndex((s) => s.scope === scope && s.locale === locale);
        if (index >= 0) slices[index] = slice;
        else slices.push(slice);
        written.push(slice);
      };
      put("shared", "", input.shared ?? {});
      for (const locale of input.locales) put("locale", locale.locale, locale.data);
      publications.set(row.id, slices);
      const next: DocumentDTO = { ...row, status: "published", updatedAt: new Date() };
      rows.set(row.id, next);
      return {
        slices: written.map((slice) => ({ ...slice, publishedAt: new Date(slice.publishedAt) })),
        revision: row.revision ?? 1,
        status: "published" as const,
      };
    },
    listPublishedContent: async (filters: {
      orgId: string;
      type: string;
      locale: string;
      defaultLocale: string;
      fields: Array<{ key: string; isLocalizable: boolean }>;
      limit: number;
    }) =>
      [...rows.values()]
        .filter(
          (row) =>
            row.orgId === filters.orgId &&
            row.type === filters.type &&
            row.status === "published" &&
            row.environment === "live",
        )
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id))
        .slice(0, filters.limit)
        .map((row) => ({
          id: row.id,
          data: composePublishedContent(
            filters.fields,
            publications.get(row.id) ?? [],
            filters.locale,
            filters.defaultLocale,
          ),
        })),
  };

  return {
    storage,
    rows,
    publications,
    archiveOps,
    setLocales: (next: string[]) => {
      locales = next;
    },
  };
}

function setup(initial?: { locales?: string[]; defaultLocale?: string }) {
  const state = createStore(initial);
  const content = createContentService(state.storage as never);
  return { ...state, content };
}

async function createEntry(
  content: ReturnType<typeof setup>["content"],
  data: Record<string, unknown> = { title: "Hello", price: 10, sku: "A1" },
) {
  return content.create(ORG, TYPE, data, { locale: "en-US" });
}

async function draftLocale(
  content: ReturnType<typeof setup>["content"],
  id: string,
  locale: string,
  data: Record<string, unknown>,
) {
  return content.updateById(ORG, TYPE, id, data, { locale });
}

async function draftShared(
  content: ReturnType<typeof setup>["content"],
  id: string,
  data: Record<string, unknown>,
) {
  return content.updateById(ORG, TYPE, id, data);
}

describe("localized content publishing", () => {
  it("archives content with a lifecycle op and is idempotent while archived", async () => {
    const { content, rows, archiveOps } = setup();
    const created = await createEntry(content);
    const audit = { actorType: "human", actorId: "user-reviewer" };

    const archived = await content.archive(ORG, TYPE, created.id, audit);
    expect(archived.status).toBe("archived");
    expect(rows.get(created.id)?.status).toBe("archived");
    expect(archiveOps).toHaveLength(1);
    expect(archiveOps[0]).toMatchObject({
      operation: "archive",
      audit,
      payload: { opType: "lifecycle", action: "archive" },
    });

    const again = await content.archive(ORG, TYPE, created.id, audit);
    expect(again.status).toBe("archived");
    expect(archiveOps).toHaveLength(1);

    // Archived rows are read-only server-side, not just hidden in the editor.
    await expect(
      draftLocale(content, created.id, "en-US", { title: "Blocked edit" }),
    ).rejects.toThrow("Archived documents are read-only");
    await expect(draftShared(content, created.id, { price: 12 })).rejects.toThrow(
      "Archived documents are read-only",
    );
    await expect(
      content.publish(ORG, TYPE, created.id, { locales: ["en-US"], expectedRevision: 1 }),
    ).rejects.toThrow("Archived documents are read-only");
  });

  it("stops serving archived content and never resumes serving from unarchive", async () => {
    const { content, storage } = setup();
    const created = await createEntry(content);
    await content.publish(ORG, TYPE, created.id, {
      locales: ["en-US"],
      expectedRevision: 1,
    });
    expect(await content.resolve(ORG, TYPE, created.id, "en-US")).not.toBeNull();
    expect(await content.listPublished(ORG, TYPE, { locale: "en-US" })).toHaveLength(1);

    await content.archive(ORG, TYPE, created.id, {
      actorType: "human",
      actorId: "user-reviewer",
    });
    expect(await content.resolve(ORG, TYPE, created.id, "en-US")).toBeNull();
    expect(await content.listPublished(ORG, TYPE, { locale: "en-US" })).toEqual([]);

    const unarchived = await storage.unarchiveDocument(ORG, created.id, {
      operation: "unarchive",
      audit: { actorType: "human", actorId: "user-reviewer" },
      payload: { opType: "lifecycle", action: "unarchive" },
    });
    expect(unarchived.status).toBe("draft");
    expect(await content.resolve(ORG, TYPE, created.id, "en-US")).toBeNull();
    expect(await content.listPublished(ORG, TYPE, { locale: "en-US" })).toEqual([]);
  });

  it("does not bump the revision when a save is data-identical", async () => {
    const { content } = setup();
    const created = await createEntry(content);

    const changed = await draftShared(content, created.id, { price: 11 });
    expect(changed.revision).toBe(2);

    const same = await draftShared(content, created.id, { price: 11 });
    expect(same.revision).toBe(2);
  });

  it("keeps public reads on the published projection when drafts save", async () => {
    const { content } = setup();
    const created = await createEntry(content);
    expect(created.revision).toBe(1);
    expect(created.status).toBe("draft");

    const published = await content.publish(ORG, TYPE, created.id, {
      locales: ["en-US"],
      expectedRevision: 1,
    });
    expect(published.publishedLocales).toEqual(["en-US"]);
    expect(published.sharedPublished).toBe(true);
    expect(published.entry.status).toBe("published");

    const liveBefore = await content.resolve(ORG, TYPE, created.id, "en-US");
    expect(liveBefore).toMatchObject({ title: "Hello", price: 10, sku: "A1" });

    const afterLocalized = await draftLocale(content, created.id, "en-US", {
      title: "Hello draft",
    });
    expect(afterLocalized.revision).toBe(2);
    const afterShared = await draftShared(content, created.id, { price: 20, sku: "A2" });
    expect(afterShared.revision).toBe(3);

    // Saving a draft never changes what visitors see.
    const liveAfter = await content.resolve(ORG, TYPE, created.id, "en-US");
    expect(liveAfter).toMatchObject({ title: "Hello", price: 10, sku: "A1" });

    const listed = await content.listPublished(ORG, TYPE, { locale: "en-US" });
    expect(listed).toEqual([{ id: created.id, data: { title: "Hello", price: 10, sku: "A1" } }]);

    const entry = await content.findById(ORG, created.id);
    const en = entry?.publication?.locales.find((locale) => locale.locale === "en-US");
    expect(en).toMatchObject({
      state: "draft_changes",
      published: true,
      hasDraftChanges: true,
      canPublish: true,
    });
    expect(en?.changedFields).toEqual(["title"]);
    expect(entry?.publication?.shared).toMatchObject({
      published: true,
      hasDraftChanges: true,
    });
    expect(entry?.publication?.shared.changedFields.sort()).toEqual(["price", "sku"]);
  });

  it("publishes only the selected locale slice; other locales keep their live values", async () => {
    const { content } = setup();
    const created = await createEntry(content);
    await content.publish(ORG, TYPE, created.id, {
      locales: ["en-US"],
      expectedRevision: 1,
    });

    await draftLocale(content, created.id, "fr-FR", { title: "Bonjour", body: "Le corps" });
    await draftLocale(content, created.id, "en-US", { title: "Hello again" });
    const current = await content.findById(ORG, created.id);
    expect(current?.revision).toBe(3);

    const published = await content.publish(ORG, TYPE, created.id, {
      locales: ["fr-FR"],
      expectedRevision: 3,
    });
    expect(published.publishedLocales).toEqual(["fr-FR"]);
    expect(published.sharedPublished).toBe(false);

    // English localized draft edit is still unpublished.
    expect(await content.resolve(ORG, TYPE, created.id, "en-US")).toMatchObject({
      title: "Hello",
      price: 10,
    });
    expect(await content.resolve(ORG, TYPE, created.id, "fr-FR")).toMatchObject({
      title: "Bonjour",
      body: "Le corps",
      price: 10,
    });

    const entry = await content.findById(ORG, created.id);
    const en = entry?.publication?.locales.find((locale) => locale.locale === "en-US");
    const fr = entry?.publication?.locales.find((locale) => locale.locale === "fr-FR");
    expect(en?.state).toBe("draft_changes");
    expect(en?.changedFields).toEqual(["title"]);
    expect(fr?.state).toBe("published");
    expect(fr?.changedFields).toEqual([]);
    expect(fr?.publishedRevision).toBe(3);
  });

  it("publishes changed shared fields for every published locale", async () => {
    const { content } = setup();
    const created = await createEntry(content);
    await content.publish(ORG, TYPE, created.id, {
      locales: ["en-US"],
      expectedRevision: 1,
    });
    await draftLocale(content, created.id, "fr-FR", { title: "Bonjour" });
    await draftLocale(content, created.id, "en-US", { title: "Hello draft" });
    await draftShared(content, created.id, { price: 25, sku: "B2" });
    const revision = (await content.findById(ORG, created.id))?.revision ?? 0;

    // Publish only French; shared changes still go live once for ALL published locales.
    const published = await content.publish(ORG, TYPE, created.id, {
      locales: ["fr-FR"],
      expectedRevision: revision,
    });
    expect(published.publishedLocales).toEqual(["fr-FR"]);
    expect(published.sharedPublished).toBe(true);

    expect(await content.resolve(ORG, TYPE, created.id, "en-US")).toMatchObject({
      title: "Hello", // en localized draft is still unpublished
      price: 25, // shared change is live for English too
      sku: "B2",
    });
    expect(await content.resolve(ORG, TYPE, created.id, "fr-FR")).toMatchObject({
      title: "Bonjour",
      price: 25,
      sku: "B2",
    });
  });

  it("publishes shared-only changes without choosing a locale carrier", async () => {
    const { content, publications } = setup();
    const created = await createEntry(content);
    await content.publish(ORG, TYPE, created.id, {
      locales: ["en-US"],
      expectedRevision: 1,
    });
    // Shared change only: no locale has a localized draft edit.
    await draftShared(content, created.id, { price: 25, sku: "B2" });
    const revision = (await content.findById(ORG, created.id))?.revision ?? 2;
    const before = (await content.findById(ORG, created.id))?.publication;
    expect(before?.locales.every((locale) => !locale.hasDraftChanges)).toBe(true);
    expect(before?.shared.hasDraftChanges).toBe(true);

    const published = await content.publish(ORG, TYPE, created.id, {
      shared: true,
      expectedRevision: revision,
    });
    expect(published.publishedLocales).toEqual([]);
    expect(published.sharedPublished).toBe(true);
    expect(published.entry.publication?.shared.hasDraftChanges).toBe(false);
    // Only the shared slice changed: no locale slice was selected or written.
    const slices = publications.get(created.id) ?? [];
    expect(slices.filter((slice) => slice.scope === "locale").map((slice) => slice.locale)).toEqual(
      ["en-US"],
    );
    expect(slices.find((slice) => slice.scope === "shared")?.data).toEqual({
      price: 25,
      sku: "B2",
    });
    expect(await content.resolve(ORG, TYPE, created.id, "en-US")).toMatchObject({
      title: "Hello",
      price: 25,
      sku: "B2",
    });
    expect(await content.resolve(ORG, TYPE, created.id, "fr-FR")).toMatchObject({
      title: "Hello",
      price: 25,
    });

    await expect(
      content.publish(ORG, TYPE, created.id, {
        shared: true,
        all: true,
        expectedRevision: revision + 1,
      }),
    ).rejects.toThrow(/exactly one/);
  });

  it("expands all to the enabled locales, rejects an invalid locale atomically, and reports it", async () => {
    const { content } = setup();
    const created = await createEntry(content);
    await content.publish(ORG, TYPE, created.id, {
      locales: ["en-US"],
      expectedRevision: 1,
    });

    // fr-FR and de-DE are enabled but have no required title yet.
    const before = await content.findById(ORG, created.id);
    await expect(
      content.publish(ORG, TYPE, created.id, {
        all: true,
        expectedRevision: before?.revision ?? 1,
      }),
    ).rejects.toThrow(ValidationError);
    await expect(
      content.publish(ORG, TYPE, created.id, {
        locales: ["en-US", "fr-FR"],
        expectedRevision: before?.revision ?? 1,
      }),
    ).rejects.toThrow(/fr-FR/);

    const entryAfterFailure = await content.findById(ORG, created.id);
    const fr = entryAfterFailure?.publication?.locales.find((locale) => locale.locale === "fr-FR");
    expect(fr?.published).toBe(false);
    expect(fr?.missingRequiredFields).toEqual(["title"]);
    expect(fr?.canPublish).toBe(false);

    await draftLocale(content, created.id, "fr-FR", { title: "Bonjour" });
    await draftLocale(content, created.id, "de-DE", { title: "Hallo" });
    const ready = await content.findById(ORG, created.id);
    await expect(
      content.publish(ORG, TYPE, created.id, {
        locales: ["es-ES"],
        expectedRevision: ready?.revision ?? 1,
      }),
    ).rejects.toThrow(/not enabled/);

    const published = await content.publish(ORG, TYPE, created.id, {
      all: true,
      expectedRevision: ready?.revision ?? 1,
    });
    expect(published.publishedLocales).toEqual(["en-US", "fr-FR", "de-DE"]);
    expect(await content.resolve(ORG, TYPE, created.id, "de-DE")).toMatchObject({
      title: "Hallo",
      price: 10,
    });
  });

  it("falls back only to the published default locale, never to a draft", async () => {
    const { content } = setup();
    const created = await createEntry(content, {
      title: "Hello",
      body: "English body",
      price: 10,
    });
    await content.publish(ORG, TYPE, created.id, {
      locales: ["en-US"],
      expectedRevision: 1,
    });
    await draftLocale(content, created.id, "fr-FR", { title: "Bonjour" });
    const rev2 = (await content.findById(ORG, created.id))?.revision ?? 2;
    await content.publish(ORG, TYPE, created.id, {
      locales: ["fr-FR"],
      expectedRevision: rev2,
    });

    // fr-FR body is optional and absent: it falls back to the published English body.
    expect(await content.resolve(ORG, TYPE, created.id, "fr-FR")).toMatchObject({
      title: "Bonjour",
      body: "English body",
      price: 10,
    });

    // A draft change to the English body must NOT leak through the fallback.
    await draftLocale(content, created.id, "en-US", { body: "Draft English body" });
    expect(await content.resolve(ORG, TYPE, created.id, "fr-FR")).toMatchObject({
      body: "English body",
    });
    // A locale that was never published uses the published default, not any draft value.
    expect(await content.resolve(ORG, TYPE, created.id, "de-DE")).toMatchObject({
      title: "Hello",
      body: "English body",
    });
  });

  it("rejects a stale revision and leaves the live slices untouched", async () => {
    const { content } = setup();
    const created = await createEntry(content);
    await content.publish(ORG, TYPE, created.id, {
      locales: ["en-US"],
      expectedRevision: 1,
    });
    await draftLocale(content, created.id, "en-US", { title: "Newer draft" });
    expect((await content.findById(ORG, created.id))?.revision).toBe(2);

    await expect(
      content.publish(ORG, TYPE, created.id, {
        locales: ["en-US"],
        expectedRevision: 1,
      }),
    ).rejects.toBeInstanceOf(ConflictError);
    expect(await content.resolve(ORG, TYPE, created.id, "en-US")).toMatchObject({
      title: "Hello",
    });
  });

  it("marks disabled locales and invalid published locales without allowing publish", async () => {
    const { content, rows, setLocales } = setup({
      locales: ["en-US", "fr-FR"],
      defaultLocale: "en-US",
    });
    const created = await createEntry(content);
    await draftLocale(content, created.id, "fr-FR", { title: "Bonjour" });
    const rev = (await content.findById(ORG, created.id))?.revision ?? 2;
    await content.publish(ORG, TYPE, created.id, {
      locales: ["fr-FR"],
      expectedRevision: rev,
    });

    // Remove a required localized value from the draft: fr-FR becomes invalid, not silently publishable.
    const row = rows.get(created.id);
    const titleMap = row?.data.title as Record<string, unknown>;
    delete titleMap["fr-FR"];
    const invalid = await content.findById(ORG, created.id);
    const fr = invalid?.publication?.locales.find((locale) => locale.locale === "fr-FR");
    expect(fr).toMatchObject({
      state: "invalid",
      published: true,
      canPublish: false,
      missingRequiredFields: ["title"],
    });
    await expect(
      content.publish(ORG, TYPE, created.id, {
        locales: ["fr-FR"],
        expectedRevision: invalid?.revision ?? rev,
      }),
    ).rejects.toThrow(/fr-FR/);

    // A locale disabled in tenant settings is listed but cannot be newly published.
    setLocales(["en-US"]);
    const disabled = await content.findById(ORG, created.id);
    const frDisabled = disabled?.publication?.locales.find((locale) => locale.locale === "fr-FR");
    expect(frDisabled).toMatchObject({ enabled: false, state: "disabled", canPublish: false });
    await expect(
      content.publish(ORG, TYPE, created.id, {
        locales: ["fr-FR"],
        expectedRevision: disabled?.revision ?? rev,
      }),
    ).rejects.toThrow(/not enabled/);
    // Saving the still-enabled locale keeps working even though the disabled locale's draft map remains.
    const savedAfterDisable = await draftLocale(content, created.id, "en-US", {
      title: "Still editable",
    });
    expect(savedAfterDisable.revision).toBe((disabled?.revision ?? rev) + 1);
    // A new write to a disabled locale is rejected rather than silently accepted.
    await expect(
      draftLocale(content, created.id, "fr-FR", { title: "Should not be written" }),
    ).rejects.toThrow(/not enabled/);
  });

  it("computes publication state from published slices and draft values (pure parity)", () => {
    const slices: ContentPublicationSlice[] = [
      {
        documentId: "d1",
        scope: "shared",
        locale: "",
        data: { price: 10 },
        sourceVersion: 4,
        publishedAt: new Date("2026-12-16T00:00:00.000Z"),
        publishedBy: "u1",
      },
      {
        documentId: "d1",
        scope: "locale",
        locale: "en-US",
        data: { title: "Hello" },
        sourceVersion: 4,
        publishedAt: new Date("2026-12-16T00:00:00.000Z"),
        publishedBy: "u1",
      },
    ];
    const draft = { title: { "en-US": "Hello", "fr-FR": "Bonjour" }, price: 12 };
    const summary = computeContentPublicationSummary(
      schema.fields,
      draft,
      5,
      slices,
      ["en-US", "fr-FR"],
      "en-US",
    );
    expect(summary.revision).toBe(5);
    expect(summary.locales.map((locale) => [locale.locale, locale.state])).toEqual([
      // Shared changes are entry-wide and live on `summary.shared`; the locale itself is still current.
      ["en-US", "published"],
      ["fr-FR", "never_published"],
    ]);
    expect(summary.shared).toMatchObject({ published: true, hasDraftChanges: true });
    expect(summary.shared.changedFields).toEqual(["price"]);
    expect(composePublishedContent(schema.fields, slices, "fr-FR", "en-US")).toEqual({
      title: "Hello",
      price: 10,
    });
  });
});

describe("published content locale fallback", () => {
  function localeSlice(locale: string, title: string): ContentPublicationSlice {
    return {
      documentId: "doc-1",
      scope: "locale",
      locale,
      data: { title },
      sourceVersion: 1,
      publishedAt: new Date(0),
      publishedBy: null,
    };
  }

  const fields = [{ key: "title", isLocalizable: true }];

  it("uses the same-language parent before the tenant default", () => {
    const slices = [localeSlice("fr", "Bonjour"), localeSlice("en-US", "Hello")];

    expect(composePublishedContent(fields, slices, "fr-CA", "en-US")).toEqual({
      title: "Bonjour",
    });
    expect(composePublishedContent(fields, slices, "de-DE", "en-US")).toEqual({
      title: "Hello",
    });
  });

  it("returns no field when only unrelated locales exist", () => {
    expect(composePublishedContent(fields, [localeSlice("es", "Hola")], "fr-CA", "en-US")).toEqual(
      {},
    );
  });
});
