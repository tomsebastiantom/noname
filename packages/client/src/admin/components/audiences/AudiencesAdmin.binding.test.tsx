// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { audiencesAdminLabels } from "@noname/layout-defaults";
import { AudiencesAdmin } from "./AudiencesAdmin";

type AudiencesProps = Parameters<typeof AudiencesAdmin>[0]["props"];

const hoisted = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
  dispatches: [] as Array<{ action: string; params?: Record<string, unknown> }>,
  loadSiteLocales: vi.fn(),
  listLayoutSummariesPage: vi.fn(),
}));

vi.mock("@json-render/react", () => ({
  useActions: () => ({
    execute: async (binding: { action: string; params?: Record<string, unknown> }) => {
      hoisted.dispatches.push(binding);
    },
  }),
  useStateValue: (path: string) => hoisted.state[path],
}));

vi.mock("../../../auth/admin-access", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../auth/admin-access")>();
  return {
    ...actual,
    useAdminSession: () => ({
      loading: false,
      session: {
        userId: "user-1",
        requireMfaForAdmin: false,
        mfaEnrolled: false,
        roles: ["admin"],
        permissions: ["tenant:manage", "analytics:view"],
        email: "admin@example.com",
        displayName: "Admin",
        avatarVisibility: "team",
      },
      retry: () => undefined,
    }),
  };
});

vi.mock("../../../documents/site-locales", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../documents/site-locales")>();
  return { ...actual, loadSiteLocales: hoisted.loadSiteLocales };
});

vi.mock("../../../documents/layout-entries", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../documents/layout-entries")>();
  return { ...actual, listLayoutSummariesPage: hoisted.listLayoutSummariesPage };
});

const DEFINITION = {
  id: "aud-1",
  orgId: "org-1",
  key: "recent_buyer",
  status: "active",
  activeVersion: 1,
  createdAt: "2026-11-30T10:00:00.000Z",
  updatedAt: "2026-11-30T10:00:00.000Z",
} as const;

const ACTIVITY = {
  type: "commerce.order.paid",
  version: 1,
  fields: { "order.status": { type: "string", operators: ["equals", "exists"] } },
} as const;

const LAYOUT = {
  id: "layout-1",
  segment: "default",
  templateName: "home",
  status: "published",
  hasContentRef: false,
  contentRef: null,
  updatedAt: "2026-11-30T10:00:00.000Z",
} as const;

function makeState(): Record<string, unknown> {
  return {
    "/admin/audiences/definitions": [DEFINITION],
    "/admin/audiences/nextCursor": null,
    "/admin/audiences/pageCursors": [null],
    "/admin/audiences/loading": false,
    "/admin/audiences/error": null,
    "/admin/audiences/activityTypes": [ACTIVITY],
    "/admin/audiences/bindings": [],
    "/admin/audiences/performance": null,
    "/admin/audiences/validation": null,
    "/admin/audiences/versions": [],
    "/admin/audiences/versionsAudienceKey": DEFINITION.key,
    "/admin/audiences/versionsLoading": false,
    "/admin/audiences/versionsError": null,
    "/admin/audiences/versionsNextCursor": null,
    "/admin/audiences/versionsPageCursors": [null],
  };
}

let container: HTMLDivElement;
let root: Root;

async function flush(ticks = 4): Promise<void> {
  for (let tick = 0; tick < ticks; tick += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

async function renderPanel(): Promise<void> {
  await act(async () => {
    root.render(
      <AudiencesAdmin props={audiencesAdminLabels as unknown as AudiencesProps} emit={() => {}} />,
    );
  });
  await flush();
}

function audienceSelect(): HTMLSelectElement {
  const select = [...container.querySelectorAll("select")].find((candidate) =>
    [...candidate.options].some((option) => option.value === DEFINITION.key),
  );
  if (!select) throw new Error("the audience selector is missing");
  return select;
}

function localeSelect(): HTMLSelectElement {
  const select = container.querySelector<HTMLSelectElement>(
    `select[aria-label="${audiencesAdminLabels.localeLabel}"]`,
  );
  if (!select) throw new Error("the binding locale selector is missing");
  return select;
}

async function selectOption(select: HTMLSelectElement, value: string): Promise<void> {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set;
    setter?.call(select, value);
    select.dispatchEvent(new Event("change", { bubbles: true }));
    await Promise.resolve();
  });
  await flush();
}

function buttonByLabel(label: string): HTMLButtonElement {
  const button = [...container.querySelectorAll("button")].find(
    (candidate) => candidate.textContent?.trim() === label,
  );
  if (!button) throw new Error(`the "${label}" button is missing`);
  return button;
}

async function selectAudience(): Promise<void> {
  await selectOption(audienceSelect(), DEFINITION.key);
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  hoisted.state = makeState();
  hoisted.dispatches = [];
  hoisted.loadSiteLocales.mockReset().mockResolvedValue({
    locales: ["en-US", "fr-CA"],
    defaultLocale: "en-US",
    missingLocalePolicy: "not_found",
  });
  hoisted.listLayoutSummariesPage.mockReset().mockResolvedValue({
    items: [LAYOUT],
    nextCursor: null,
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("AudiencesAdmin binding locale selector", () => {
  it("offers only the tenant's enabled locales plus the tenant-agnostic option", async () => {
    await renderPanel();
    await selectAudience();

    const select = localeSelect();
    expect(select.tagName).toBe("SELECT");
    expect([...select.options].map((option) => option.value)).toEqual(["", "en-US", "fr-CA"]);
    expect([...select.options].map((option) => option.textContent)).toEqual([
      "All locales",
      "en-US",
      "fr-CA",
    ]);
    expect(select.value).toBe("");
    expect(select.disabled).toBe(false);
    expect(container.querySelector('input[placeholder="en-US (optional)"]')).toBeNull();
  });

  it("disables the locale selector while the tenant locale registry loads", async () => {
    let resolveLocales: ((value: { locales: string[]; defaultLocale: string }) => void) | undefined;
    hoisted.loadSiteLocales.mockReturnValue(
      new Promise((resolve) => {
        resolveLocales = resolve;
      }),
    );
    await renderPanel();
    await selectAudience();

    const select = localeSelect();
    expect(select.disabled).toBe(true);
    expect(container.textContent).toContain(audiencesAdminLabels.localeOptionsLoadingLabel);

    await act(async () => {
      resolveLocales?.({ locales: ["en-US"], defaultLocale: "en-US" });
      await Promise.resolve();
    });
    await flush();
    expect(localeSelect().disabled).toBe(false);
    expect([...localeSelect().options].map((option) => option.value)).toEqual(["", "en-US"]);
  });

  it("submits the selected enabled locale with the binding draft", async () => {
    await renderPanel();
    await selectAudience();
    await selectOption(localeSelect(), "fr-CA");

    const submit = buttonByLabel(audiencesAdminLabels.addBindingLabel);
    expect(submit.disabled).toBe(false);
    await act(async () => {
      submit.click();
      await Promise.resolve();
    });
    await flush();

    const created = hoisted.dispatches.find((entry) => entry.action === "createAudienceBinding");
    expect(created?.params).toMatchObject({
      audienceKey: DEFINITION.key,
      input: {
        pageKey: "/",
        locale: "fr-CA",
        schemaId: "layout-1",
        variantId: "default",
        goalEvent: "commerce.order.paid",
        attributionWindowDays: 30,
      },
    });
  });

  it("keeps the locale choice disabled and all-locales submission valid when locales fail to load", async () => {
    hoisted.loadSiteLocales.mockRejectedValue(new Error("HTTP 503"));
    await renderPanel();
    await selectAudience();

    const select = localeSelect();
    expect(select.disabled).toBe(true);
    expect([...select.options].map((option) => option.value)).toEqual([""]);
    expect(container.textContent).toContain(audiencesAdminLabels.localeOptionsErrorLabel);
    expect(container.querySelector('input[placeholder="en-US (optional)"]')).toBeNull();

    const submit = buttonByLabel(audiencesAdminLabels.addBindingLabel);
    expect(submit.disabled).toBe(false);
    await act(async () => {
      submit.click();
      await Promise.resolve();
    });
    await flush();

    const created = hoisted.dispatches.find((entry) => entry.action === "createAudienceBinding");
    expect(created?.params).toMatchObject({
      audienceKey: DEFINITION.key,
      input: { locale: null },
    });
  });

  it("shows only all-locales and explains it when the tenant has no enabled locales", async () => {
    hoisted.loadSiteLocales.mockResolvedValue({
      locales: [],
      defaultLocale: "en-US",
      missingLocalePolicy: "not_found",
    });
    await renderPanel();
    await selectAudience();

    const select = localeSelect();
    expect(select.disabled).toBe(false);
    expect([...select.options].map((option) => option.value)).toEqual([""]);
    expect(container.textContent).toContain(audiencesAdminLabels.localeOptionsEmptyLabel);
  });
});
