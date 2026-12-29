// @vitest-environment happy-dom

import type { ContentEntryDto } from "@noname/contracts";
import { adminContentSpec } from "@noname/layout-defaults/specs";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ContentEditorTarget } from "./content-admin-url";
import type { ContentLocalePublication, ContentPublication } from "./content-entry-editor-state";
import type { ContentEntryAdminLabels } from "./content-entry-types";

const api = vi.hoisted(() => ({
  getContentType: vi.fn(),
  getContentEntry: vi.fn(),
  listEnabledContentLocales: vi.fn(),
  listContentEntriesPage: vi.fn(),
  saveContentEntry: vi.fn(),
  publishContentEntry: vi.fn(),
  archiveContentEntry: vi.fn(),
  createContentEntry: vi.fn(),
  deleteContentEntry: vi.fn(),
  fetchRefBackrefs: vi.fn(),
  fetchScopeCollections: vi.fn(),
}));

vi.mock("../../../documents/content-entries", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../documents/content-entries")>();
  return {
    ...actual,
    getContentType: api.getContentType,
    getContentEntry: api.getContentEntry,
    listEnabledContentLocales: api.listEnabledContentLocales,
    listContentEntriesPage: api.listContentEntriesPage,
    saveContentEntry: api.saveContentEntry,
    publishContentEntry: api.publishContentEntry,
    archiveContentEntry: api.archiveContentEntry,
    createContentEntry: api.createContentEntry,
    deleteContentEntry: api.deleteContentEntry,
    fetchRefBackrefs: api.fetchRefBackrefs,
  };
});

vi.mock("../../../auth/document-scope", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../auth/document-scope")>();
  return {
    ...actual,
    fetchScopeCollections: api.fetchScopeCollections,
    fetchDocumentEditors: async () => ({ items: [], nextCursor: null }),
    fetchDocumentPublishers: async () => ({ items: [], nextCursor: null }),
  };
});

vi.mock("../../../auth/team-users", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../auth/team-users")>();
  return {
    ...actual,
    fetchTeamUsers: async () => ({ items: [], nextCursor: null }),
  };
});

vi.mock("../../../documents/document-ops", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../documents/document-ops")>();
  return {
    ...actual,
    listDocumentOps: vi.fn(async (documentId: string) => ({
      documentId,
      items: [],
      nextCursor: null,
    })),
    getDocumentLifecycle: vi.fn(async () => ({
      owner: null,
      archived: false,
      usage: { signal: "publication", windowDays: 90, count: 0, lastUsedAt: null },
      stale: { isStale: true, reasons: ["owner_missing"] },
    })),
    setDocumentOwner: vi.fn(),
    unarchiveDocument: vi.fn(),
  };
});

import { ContentEntryEditor } from "./content-entry-editor";
import {
  getDocumentLifecycle,
  listDocumentOps,
  setDocumentOwner,
} from "../../../documents/document-ops";

const LABELS = (() => {
  const spec = adminContentSpec as
    { elements?: Record<string, { type?: unknown; props?: Record<string, unknown> }> } | undefined;
  const panel = Object.values(spec?.elements ?? {}).find(
    (element) => element.type === "ContentEntryAdmin",
  );
  return (panel?.props ?? {}) as unknown as ContentEntryAdminLabels;
})();

const SCHEMA = {
  fields: [
    {
      key: "title",
      type: "text" as const,
      required: true,
      isLocalizable: true,
      label: "Title",
    },
    {
      key: "price",
      type: "text" as const,
      required: false,
      isLocalizable: false,
      label: "Price",
    },
  ],
};

function locale(
  overrides: Partial<ContentLocalePublication> & { locale: string },
): ContentLocalePublication {
  return {
    enabled: true,
    state: "published",
    published: true,
    hasDraftChanges: false,
    canPublish: true,
    changedFields: [],
    missingRequiredFields: [],
    errors: [],
    publishedAt: "2026-12-16T10:00:00.000Z",
    publishedRevision: 1,
    ...overrides,
  };
}

function publication(
  locales: ContentLocalePublication[],
  shared: Partial<ContentPublication["shared"]> = {},
): ContentPublication {
  return {
    defaultLocale: "en-US",
    revision: 2,
    locales,
    shared: {
      published: true,
      hasDraftChanges: false,
      changedFields: [],
      missingRequiredFields: [],
      errors: [],
      publishedAt: "2026-12-16T10:00:00.000Z",
      publishedRevision: 1,
      ...shared,
    },
  };
}

function baseEntry(): ContentEntryDto {
  return {
    id: "e1",
    orgId: "o1",
    key: "about",
    version: 1,
    schemaVersion: 1,
    segment: "default",
    environment: "live",
    snapshotId: null,
    status: "draft",
    baseVersion: null,
    data: { title: { "en-US": "Hello" }, price: "10" },
    meta: {},
    collectionId: null,
    createdAt: "2026-12-16T09:00:00.000Z",
    updatedAt: "2026-12-16T09:00:00.000Z",
    revision: 2,
    type: "page",
    publication: publication([
      locale({
        locale: "en-US",
        state: "draft_changes",
        hasDraftChanges: true,
        changedFields: ["title"],
      }),
      locale({
        locale: "fr-FR",
        state: "never_published",
        published: false,
        canPublish: false,
        missingRequiredFields: ["title"],
      }),
    ]),
  };
}

let container: HTMLDivElement;
let root: Root;
let onLocaleChange: (locale: string) => void;
let onDirtyChange: (dirty: boolean) => void;
let onSaved: () => void;
let onDeleted: () => void;
let onBack: () => void;
let onCreated: (id: string) => void;
let confirmMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  api.getContentType.mockResolvedValue({ name: "page", schema: SCHEMA });
  api.getContentEntry.mockResolvedValue(baseEntry());
  api.listEnabledContentLocales.mockResolvedValue({
    locales: ["en-US", "fr-FR"],
    defaultLocale: "en-US",
  });
  api.listContentEntriesPage.mockResolvedValue({ items: [], nextCursor: null });
  api.fetchScopeCollections.mockResolvedValue({ items: [], nextCursor: null });
  api.fetchRefBackrefs.mockResolvedValue({ items: [], nextCursor: null });
  api.saveContentEntry.mockImplementation(
    async (input: { values: Record<string, string>; locale: string }) => {
      const entry = baseEntry();
      const title = entry.data.title as Record<string, string>;
      return {
        ...entry,
        revision: 3,
        data: {
          ...entry.data,
          title: { ...title, [input.locale]: input.values.title },
          price: input.values.price,
        },
        publication: publication(entry.publication!.locales, {
          hasDraftChanges: true,
          changedFields: ["price"],
        }),
      };
    },
  );
  api.publishContentEntry.mockResolvedValue({
    entry: {
      ...baseEntry(),
      status: "published",
      revision: 3,
      publication: publication([
        locale({ locale: "en-US" }),
        locale({
          locale: "fr-FR",
          state: "never_published",
          published: false,
          canPublish: false,
          missingRequiredFields: ["title"],
        }),
      ]),
    },
    publishedLocales: ["en-US"],
    sharedPublished: false,
  });
  api.deleteContentEntry.mockResolvedValue(undefined);
  api.createContentEntry.mockResolvedValue("created-1");
  onLocaleChange = vi.fn();
  onDirtyChange = vi.fn();
  onSaved = vi.fn();
  onDeleted = vi.fn();
  onBack = vi.fn();
  onCreated = vi.fn();
  confirmMock = vi.fn(() => false);
  window.confirm = confirmMock as unknown as typeof window.confirm;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  vi.restoreAllMocks();
  act(() => root.unmount());
  container.remove();
});

function EditorHarness({ initialLocale }: { initialLocale?: string }) {
  const [locale, setLocale] = useState<string | undefined>(initialLocale);
  const target: ContentEditorTarget = {
    kind: "entry",
    type: "page",
    id: "e1",
    ...(locale ? { locale } : {}),
  };
  return (
    <ContentEntryEditor
      target={target}
      labels={LABELS}
      fallbackLocale="en-US"
      canPublish
      canManageAccess={false}
      canWrite
      folderAccess="denied"
      backHref="/admin/content"
      onBack={onBack}
      onLocaleChange={(next) => {
        setLocale(next);
        onLocaleChange(next);
      }}
      onCreated={onCreated}
      onSaved={onSaved}
      onDeleted={onDeleted}
      onDirtyChange={onDirtyChange}
    />
  );
}

async function flush() {
  for (let index = 0; index < 4; index += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await act(async () => {
      await Promise.resolve();
    });
  }
}

async function waitFor(predicate: () => boolean, message: string) {
  for (let index = 0; index < 20; index += 1) {
    if (predicate()) return;
    await flush();
  }
  throw new Error(message);
}

async function renderHarness(initialLocale?: string) {
  await act(async () => {
    root.render(<EditorHarness initialLocale={initialLocale} />);
  });
  await flush();
  await waitFor(() => container.querySelector("input#title") !== null, "editor field did not load");
}

function titleInput(): HTMLInputElement {
  const input = container.querySelector<HTMLInputElement>("input#title");
  if (!input) throw new Error("title input not found");
  return input;
}

function typeInto(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
  if (!setter) throw new Error("no native value setter");
  setter.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function tab(localeCode: string): HTMLButtonElement {
  const button = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
    (candidate) => candidate.textContent?.includes(localeCode),
  );
  if (!button) throw new Error(`no locale tab for ${localeCode}`);
  return button;
}

describe("ContentEntryEditor locale tabs, shared section and dirty guard", () => {
  it("keeps the single locale's publication state without orphaned tab semantics", async () => {
    api.listEnabledContentLocales.mockResolvedValue({
      locales: ["en-US"],
      defaultLocale: "en-US",
    });
    api.getContentEntry.mockResolvedValue({
      ...baseEntry(),
      publication: publication([
        locale({
          locale: "en-US",
          state: "draft_changes",
          hasDraftChanges: true,
          changedFields: ["title"],
        }),
      ]),
    });

    await renderHarness("en-US");

    expect(container.querySelectorAll('[role="tab"]')).toHaveLength(0);
    expect(container.textContent).toContain(LABELS.localeStateDraftChangesLabel);
    expect(container.querySelector("#content-locale-panel")?.getAttribute("role")).toBeNull();
    expect(titleInput().value).toBe("Hello");
  });

  it("renders shared fields once, only the active locale's localizable fields, and a fallback hint", async () => {
    await renderHarness("en-US");
    expect(container.querySelectorAll("h2")).toHaveLength(2);
    expect(container.textContent).toContain(LABELS.sharedFieldsHeading);
    expect(container.querySelectorAll("input#price")).toHaveLength(1);
    expect(container.querySelectorAll("input#title")).toHaveLength(1);
    expect(
      [...container.querySelectorAll('[role="tab"]')].map((node) =>
        node.getAttribute("aria-selected"),
      ),
    ).toEqual(["true", "false"]);
    expect(titleInput().value).toBe("Hello");

    await act(async () => {
      tab("fr-FR").click();
    });
    await flush();
    await waitFor(
      () => tab("fr-FR").getAttribute("aria-selected") === "true",
      "locale did not switch",
    );
    await waitFor(() => titleInput().value === "", "empty French title was not loaded");
    expect(container.querySelector<HTMLInputElement>("input#price")?.value).toBe("10");
    expect(container.textContent).toContain("Falls back");
    expect(container.textContent).toContain("Hello");
    expect(onLocaleChange).toHaveBeenLastCalledWith("fr-FR");
  });

  it("confirms before discarding dirty locale edits and keeps the values when cancelled", async () => {
    await renderHarness("en-US");
    await act(async () => {
      typeInto(titleInput(), "Changed in English");
    });
    const confirm = confirmMock;

    await act(async () => {
      tab("fr-FR").click();
    });
    await flush();
    expect(confirm).toHaveBeenCalledWith(LABELS.unsavedChangesConfirm);
    expect(tab("en-US").getAttribute("aria-selected")).toBe("true");
    expect(titleInput().value).toBe("Changed in English");

    confirmMock.mockReturnValue(true);
    await act(async () => {
      tab("fr-FR").click();
    });
    await flush();
    expect(tab("fr-FR").getAttribute("aria-selected")).toBe("true");
    expect(titleInput().value).toBe("");
    expect(confirm).toHaveBeenCalledTimes(2);
  });

  it("saves only a draft with the active locale, resets dirty tracking, and never publishes", async () => {
    await renderHarness("en-US");
    await act(async () => {
      typeInto(titleInput(), "Changed in English");
    });
    const saveButton = [...container.querySelectorAll("button")].find((button) =>
      button.textContent?.includes(LABELS.saveDraftLabel),
    );
    if (!saveButton) throw new Error("save button not found");
    await act(async () => {
      saveButton.click();
    });
    await flush();

    expect(api.saveContentEntry).toHaveBeenCalledTimes(1);
    expect(api.saveContentEntry.mock.calls[0]?.[0]).toMatchObject({
      contentType: "page",
      id: "e1",
      locale: "en-US",
      values: { title: "Changed in English", price: "10" },
    });
    expect(api.publishContentEntry).not.toHaveBeenCalled();
    expect(onSaved).toHaveBeenCalled();
    expect(container.textContent).toContain(LABELS.entrySavedMessage);

    await act(async () => {
      tab("fr-FR").click();
    });
    await flush();
    expect(confirmMock).not.toHaveBeenCalled();
    expect(tab("fr-FR").getAttribute("aria-selected")).toBe("true");
  });

  it("opens the scoped publish dialog after saving the draft, then publishes the chosen locale at the fresh revision", async () => {
    await renderHarness("en-US");
    await act(async () => {
      typeInto(titleInput(), "Changed in English");
    });
    const publishButton = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === LABELS.publishLabel,
    );
    if (!publishButton) throw new Error("publish button not found");
    await act(async () => {
      publishButton.click();
    });
    await flush();
    expect(api.saveContentEntry).toHaveBeenCalledTimes(1);
    expect(api.publishContentEntry).not.toHaveBeenCalled();
    await waitFor(
      () => container.querySelector('[role="dialog"]') !== null,
      "publish dialog did not open",
    );
    expect(container.textContent).toContain(LABELS.publishDialogTitle);

    const confirmButton = [...container.querySelectorAll("button")].find(
      (button) => button.textContent?.includes("en-US") && button.textContent?.includes("Publish"),
    );
    if (!confirmButton) throw new Error("confirm publish button not found");
    await act(async () => {
      confirmButton.click();
    });
    await flush();
    expect(api.publishContentEntry).toHaveBeenCalledWith("page", "e1", {
      locales: ["en-US"],
      expectedRevision: 3,
    });
    expect(container.textContent).toContain("Published: en-US.");
    expect(container.textContent).toContain(LABELS.publishResultNoRemainingLabel);
    expect(onSaved).toHaveBeenCalledTimes(2);
  });

  it("archives the entry through the history panel and shows the archived notice", async () => {
    api.archiveContentEntry.mockResolvedValueOnce({
      ...baseEntry(),
      status: "archived",
      revision: 3,
    });
    await renderHarness("en-US");
    await flush();
    confirmMock.mockReturnValueOnce(true);

    const archiveButton = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === LABELS.archiveLabel,
    );
    if (!archiveButton) throw new Error("archive button not found");
    api.getContentEntry.mockResolvedValueOnce({
      ...baseEntry(),
      status: "archived",
      revision: 3,
    });
    vi.mocked(getDocumentLifecycle).mockResolvedValueOnce({
      owner: null,
      archived: true,
      usage: { signal: "publication", windowDays: 90, count: 0, lastUsedAt: null },
      stale: { isStale: true, reasons: ["owner_missing"] },
    });
    await act(async () => {
      archiveButton.click();
    });
    await flush();
    await flush();

    expect(confirmMock).toHaveBeenCalledWith(LABELS.archiveConfirmMessage);
    expect(api.archiveContentEntry).toHaveBeenCalledWith("page", "e1");
    expect(container.textContent).toContain(LABELS.archivedNotice);
    const labels = [...container.querySelectorAll("button")].map((button) => button.textContent);
    expect(labels).not.toContain(LABELS.saveDraftLabel);
    expect(labels).not.toContain(LABELS.publishLabel);
    expect(labels).not.toContain(LABELS.deleteLabel);
    const readOnlyFieldset = container.querySelector("fieldset[disabled]");
    expect(readOnlyFieldset).not.toBeNull();
    expect(readOnlyFieldset?.querySelector("#title")).not.toBeNull();
    expect(container.textContent).toContain(LABELS.unarchiveLabel);
  });

  it("keeps unsaved edits and shows no draft-save notice when the owner changes", async () => {
    vi.mocked(setDocumentOwner).mockResolvedValueOnce({
      owner: { type: "user", id: "user-1" },
      archived: false,
      usage: { signal: "publication", windowDays: 90, count: 0, lastUsedAt: null },
      stale: { isStale: false, reasons: [] },
    });
    vi.mocked(getDocumentLifecycle).mockResolvedValue({
      owner: { type: "user", id: "user-1" },
      archived: false,
      usage: { signal: "publication", windowDays: 90, count: 0, lastUsedAt: null },
      stale: { isStale: false, reasons: [] },
    });
    api.getContentEntry.mockResolvedValueOnce({
      ...baseEntry(),
      revision: 3,
      updatedAt: "2026-12-29T16:00:00.000Z",
    });
    await renderHarness("en-US");
    await flush();

    await act(async () => {
      typeInto(titleInput(), "Unsaved draft title");
    });
    const assign = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === LABELS.assignOwnerLabel,
    );
    if (!assign) throw new Error("assign owner button not found");
    await act(async () => {
      assign.click();
    });
    await flush();
    await flush();

    expect(vi.mocked(setDocumentOwner)).toHaveBeenCalledWith("e1", undefined);
    expect(titleInput().value).toBe("Unsaved draft title");
    expect(container.textContent).not.toContain(LABELS.entrySavedMessage);
    expect(container.textContent).toContain("user-1");
  });

  it("shows the published locale and shared scope in history", async () => {
    vi.mocked(listDocumentOps).mockResolvedValueOnce({
      documentId: "e1",
      items: [
        {
          id: "op-publish",
          orgId: "o1",
          documentId: "e1",
          serverVersion: 5,
          operation: "publish",
          actorType: "human",
          actorId: "user-editor",
          onBehalfOf: null,
          taskId: null,
          clientId: null,
          clientSeq: null,
          payload: {
            opType: "lifecycle",
            action: "publish",
            locales: ["en-US", "fr-FR"],
            sharedPublished: true,
          },
          documentRevision: null,
          sourceRevision: 4,
          changes: [],
          createdAt: "2026-12-29T15:00:00.000Z",
        },
      ],
      nextCursor: null,
    });
    await renderHarness("en-US");
    await flush();
    await flush();

    expect(container.textContent).toContain(LABELS.editHistoryScopeLabel);
    expect(container.textContent).toContain(`en-US, fr-FR, ${LABELS.editHistoryScopeSharedLabel}`);
    expect(container.textContent).toContain("Revision 4");
  });
});
