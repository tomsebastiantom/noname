// @vitest-environment happy-dom

import { readFileSync } from "node:fs";
import {
  type ComponentRegistry,
  createStateStore,
  JSONUIProvider,
  type SetState,
} from "@json-render/react";
import { siteLocalesLabels } from "@noname/layout-defaults";
import { adminPlatformSpec } from "@noname/layout-defaults/specs";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => ({
  manifest: { permissions: ["releases:platform_read", "releases:platform_write"] } as Record<
    string,
    unknown
  >,
}));

vi.mock("../../../platform/admin-manifest", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../platform/admin-manifest")>();
  return {
    ...actual,
    useAdminManifest: () =>
      ({
        status: "ready",
        manifest: hoisted.manifest,
        error: null,
      }) as never,
  };
});

const localeMocks = vi.hoisted(() => ({
  loadSiteLocales: vi.fn(),
  saveSiteLocales: vi.fn(),
  previewDefaultLocale: vi.fn(),
  migrateDefaultLocale: vi.fn(),
}));

vi.mock("../../../documents/site-locales", () => localeMocks);

import { ADMIN_STATE } from "../../../core/admin-state";
import { handlers } from "../../../platform/handlers";
import { PlatformTenantsAdmin, type PlatformTenantsAdminProps } from "./PlatformTenantsAdmin";

const platformPanel = Object.values(adminPlatformSpec.elements ?? {}).find(
  (element) => element.type === "PlatformTenantsAdmin",
);
const LABELS = (platformPanel?.props ?? {}) as PlatformTenantsAdminProps;
// A published panel seeded before the onboarding link/Languages disclosure/invite-result notice existed:
// all four props are absent, so the component must use its constants fallbacks.
const {
  languagesLabel: _languagesLabel,
  onboardingHref: _onboardingHref,
  onboardingLinkLabel: _onboardingLinkLabel,
  inviteEmailQueuedMessage: _inviteEmailQueuedMessage,
  inviteEmailNotQueuedMessage: _inviteEmailNotQueuedMessage,
  inviteFailedNoticeTemplate: _inviteFailedNoticeTemplate,
  repairTemplatesLabel: _repairTemplatesLabel,
  repairTemplatesNoticeTemplate: _repairTemplatesNoticeTemplate,
  repairTemplatesFailedMessage: _repairTemplatesFailedMessage,
  ...LEGACY_LABELS
} = LABELS;

let container: HTMLDivElement;
let root: Root;
let store: ReturnType<typeof createStateStore>;

async function flush(): Promise<void> {
  for (let index = 0; index < 12; index += 1) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

async function renderAdmin(labels: PlatformTenantsAdminProps = LABELS): Promise<void> {
  const actionHandlers = handlers(
    () => store.set.bind(store) as unknown as SetState,
    () => store.getSnapshot(),
  );
  await act(async () => {
    root.render(
      <JSONUIProvider registry={{} as ComponentRegistry} store={store} handlers={actionHandlers}>
        <PlatformTenantsAdmin props={labels} emit={() => undefined} />
      </JSONUIProvider>,
    );
    await flush();
  });
}

function seedRows(): void {
  store.set(ADMIN_STATE.platform.tenants, [
    { orgId: "org-1", slug: "yogastore", status: "active", plan: null },
  ]);
  store.set(ADMIN_STATE.platform.rows, {
    "org-1": { provisioning: "ready", verdict: "missing", purge: { kind: "none" } },
  });
  store.set(ADMIN_STATE.platform.loading, false);
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  window.history.replaceState({}, "", "/admin/platform");
  hoisted.manifest = { permissions: ["releases:platform_read", "releases:platform_write"] };
  localeMocks.loadSiteLocales.mockReset();
  localeMocks.saveSiteLocales.mockReset();
  localeMocks.previewDefaultLocale.mockReset();
  localeMocks.migrateDefaultLocale.mockReset();
  localeMocks.loadSiteLocales.mockResolvedValue({
    locales: ["fr-CA"],
    defaultLocale: "fr-CA",
    missingLocalePolicy: "not_found",
  });
  store = createStateStore({});
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("PlatformTenantsAdmin", () => {
  it("keeps the Languages disclosure usable when a published panel predates its label", async () => {
    seedRows();
    await renderAdmin(LEGACY_LABELS);

    const button = [...container.querySelectorAll("button")].find(
      (candidate) => candidate.textContent === "Languages",
    );
    expect(button).toBeDefined();
    expect(button?.getAttribute("aria-expanded")).toBe("false");
    expect(container.textContent).toContain("yogastore");
    // The onboarding link falls back to the path/label constants on a panel that predates the props.
    const onboardingLink = container.querySelector<HTMLAnchorElement>(
      'a[href="/admin/platform/onboarding"]',
    );
    expect(onboardingLink?.textContent).toBe("Onboard a tenant");
  });

  it("offers notification-template repair with fallback copy and renders its counts", async () => {
    seedRows();
    store.set(ADMIN_STATE.platform.notice, {
      kind: "notificationTemplatesRepaired",
      examined: 2,
      skipped: 1,
      ensured: 1,
      failed: 1,
      noRecord: 0,
    });
    await renderAdmin(LEGACY_LABELS);

    const button = [...container.querySelectorAll("button")].find(
      (candidate) => candidate.textContent === "Repair notification templates",
    );
    expect(button).toBeDefined();
    expect(container.textContent).toContain(
      "Notification templates: examined 2, skipped 1, ensured 1, failed 1, no record 0.",
    );
  });

  it("renders the durable repair's progress counts with the same notice copy", async () => {
    seedRows();
    store.set(ADMIN_STATE.platform.notice, {
      kind: "notificationTemplatesProgress",
      examined: 25,
      skipped: 1,
      ensured: 24,
      failed: 0,
      noRecord: 0,
    });
    await renderAdmin(LEGACY_LABELS);

    expect(container.textContent).toContain(
      "Notification templates: examined 25, skipped 1, ensured 24, failed 0, no record 0.",
    );
  });

  it("replaces the inline create form with a link to onboarding and keeps release/backfill/refresh", async () => {
    seedRows();
    await renderAdmin();

    const onboarding = container.querySelector<HTMLAnchorElement>(
      `a[href="${LABELS.onboardingHref}"]`,
    );
    expect(onboarding?.textContent).toBe(LABELS.onboardingLinkLabel);
    // Release id is still the Promote input, and Backfill/Refresh remain on the toolbar.
    expect(
      container.querySelector(`input[placeholder="${LABELS.releaseIdPlaceholder}"]`),
    ).not.toBeNull();
    expect(container.textContent).toContain(LABELS.backfillLabel);
    expect(container.textContent).toContain(LABELS.refreshLabel);
    // The slug-only create control is gone: no slug input and no create button remain.
    expect(container.querySelector('input[placeholder="acme"]')).toBeNull();
    expect([...container.querySelectorAll("button")].some((b) => b.textContent === "Create")).toBe(
      false,
    );
    // Promote/rollback/history and per-row invite still render.
    expect(container.textContent).toContain(LABELS.promoteLabel);
    expect(container.textContent).toContain(LABELS.inviteLabel);
    expect(container.textContent).toContain(LABELS.languagesLabel ?? "Languages");
  });

  it("auto-opens the tenant's Languages disclosure from ?tenant=<orgId>", async () => {
    window.history.replaceState({}, "", "/admin/platform?tenant=org-1");
    seedRows();
    await renderAdmin();

    const button = [...container.querySelectorAll("button")].find(
      (candidate) => candidate.textContent === (LABELS.languagesLabel ?? "Languages"),
    );
    expect(button?.getAttribute("aria-expanded")).toBe("true");
    expect(container.querySelector("#tenant-locales-org-1")).not.toBeNull();
    // The disclosure mounts the real form, which loads through the platform per-tenant locale route.
    expect(localeMocks.loadSiteLocales).toHaveBeenCalledWith("org-1");
    expect(container.textContent).toContain("Français (Canada)");
    // No `adminLanguage.siteLocalesLabels` on this manifest: the disclosure uses the shipped constants.
    const disclosure = container.querySelector("#tenant-locales-org-1");
    expect(disclosure?.textContent ?? "").not.toContain(siteLocalesLabels.title);
    expect(container.textContent).toContain(siteLocalesLabels.enabledLocalesLabel);
    expect(container.textContent).toContain(siteLocalesLabels.saveLabel);
  });

  it("writes and clears the tenant in the URL when the Languages disclosure is toggled", async () => {
    seedRows();
    await renderAdmin();
    const languagesButton = (): HTMLButtonElement | undefined =>
      [...container.querySelectorAll("button")].find(
        (candidate) => candidate.textContent === (LABELS.languagesLabel ?? "Languages"),
      );

    expect(window.location.search).toBe("");
    await act(async () => {
      languagesButton()?.click();
      await flush();
    });
    expect(window.location.search).toBe("?tenant=org-1");
    expect(languagesButton()?.getAttribute("aria-expanded")).toBe("true");
    expect(container.querySelector("#tenant-locales-org-1")).not.toBeNull();

    await act(async () => {
      languagesButton()?.click();
      await flush();
    });
    expect(window.location.search).toBe("");
    expect(languagesButton()?.getAttribute("aria-expanded")).toBe("false");
    expect(container.querySelector("#tenant-locales-org-1")).toBeNull();
  });

  it("localizes the platform Languages disclosure from manifest.adminLanguage.siteLocalesLabels", async () => {
    const FRENCH = {
      title: "Langues",
      description: "Choisissez les langues publiées par ce site.",
      loadingLabel: "Chargement des langues…",
      saveLabel: "Enregistrer les langues",
      savingLabel: "Enregistrement…",
      enabledLocalesLabel: "Langues activées",
    };
    hoisted.manifest = {
      permissions: ["releases:platform_read", "releases:platform_write"],
      adminLanguage: { siteLocalesLabels: FRENCH },
    };
    window.history.replaceState({}, "", "/admin/platform?tenant=org-1");
    seedRows();
    // LEGACY_LABELS has no `languagesLabel`, so the disclosure button itself also falls back to the
    // localized title from the manifest.
    await renderAdmin(LEGACY_LABELS);

    expect(container.querySelector("#tenant-locales-org-1")).not.toBeNull();
    expect(container.textContent).toContain("Langues");
    expect(container.textContent).toContain(FRENCH.enabledLocalesLabel);
    expect(container.textContent).not.toContain(FRENCH.description);
    expect(container.textContent).toContain("Enregistrer les langues");
    expect(container.textContent).not.toContain("Save languages");
    expect(localeMocks.loadSiteLocales).toHaveBeenCalledWith("org-1");
  });

  it("merges partial manifest labels over the base copy and ignores blank/unknown keys", async () => {
    hoisted.manifest = {
      permissions: ["releases:platform_read", "releases:platform_write"],
      adminLanguage: {
        siteLocalesLabels: {
          title: "Titre localisé",
          enabledLocalesLabel: "Langues activées",
          saveLabel: "",
          unknownKey: "x",
        },
      },
    };
    window.history.replaceState({}, "", "/admin/platform?tenant=org-1");
    seedRows();
    await renderAdmin();

    expect(container.textContent).toContain("Langues activées");
    const disclosure = container.querySelector("#tenant-locales-org-1");
    expect(disclosure?.textContent ?? "").not.toContain("Titre localisé");
    // Missing/blank keys keep the shipped English fallback for that key.
    expect(container.textContent).toContain(siteLocalesLabels.saveLabel);
    expect(container.textContent).not.toContain("unknownKey");
  });

  it("reports a failed per-row invite with the console sentence, and a console-specific fallback for older panels", async () => {
    seedRows();
    store.set(ADMIN_STATE.platform.notice, { kind: "inviteFailed", email: "owner@example.com" });
    await renderAdmin();
    expect(container.textContent).toContain(
      "Invite failed for owner@example.com. The tenant was not changed.",
    );

    act(() => root.unmount());
    root = createRoot(container);
    await renderAdmin(LEGACY_LABELS);
    // The console fallback is about an existing tenant — never the onboarding "still created" sentence.
    expect(container.textContent).toContain("Invite failed for owner@example.com.");
    expect(container.textContent).not.toContain("still created");
  });

  it("reports queued vs not-queued invite email copy without ever claiming delivery", async () => {
    seedRows();
    store.set(ADMIN_STATE.platform.notice, {
      kind: "invited",
      email: "owner@example.com",
      emailQueued: true,
    });
    await renderAdmin();
    expect(container.textContent).toContain(
      "Invited owner@example.com. Invite email queued for delivery.",
    );
    expect(container.textContent).not.toContain("delivered");

    act(() => root.unmount());
    root = createRoot(container);
    store.set(ADMIN_STATE.platform.notice, {
      kind: "invited",
      email: "owner@example.com",
      emailQueued: false,
    });
    await renderAdmin(LEGACY_LABELS);
    expect(container.textContent).toContain(
      "Invited owner@example.com. The invite email was not queued for delivery.",
    );
    expect(container.textContent).not.toContain("delivered");
  });

  it("never creates a tenant inline (source guard for the single create path)", () => {
    const source = readFileSync(
      "packages/client/src/admin/components/platform/PlatformTenantsAdmin.tsx",
      "utf8",
    );
    expect(source).not.toContain("createPlatformTenant");
    expect(source).not.toMatch(/newTenantSlug|createLabel/);
  });
});
