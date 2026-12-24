// @vitest-environment happy-dom

import { readFileSync } from "node:fs";
import {
  type ComponentRegistry,
  createStateStore,
  JSONUIProvider,
  type SetState,
} from "@json-render/react";
import { adminPlatformSpec } from "@noname/layout-defaults/specs";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../platform/admin-manifest", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../platform/admin-manifest")>();
  return {
    ...actual,
    useAdminManifest: () =>
      ({
        status: "ready",
        manifest: { permissions: ["releases:platform_read", "releases:platform_write"] },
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
  inviteFailedNoticeTemplate: _inviteFailedNoticeTemplate,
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

  it("never creates a tenant inline (source guard for the single create path)", () => {
    const source = readFileSync(
      "packages/client/src/admin/components/platform/PlatformTenantsAdmin.tsx",
      "utf8",
    );
    expect(source).not.toContain("createPlatformTenant");
    expect(source).not.toMatch(/newTenantSlug|createLabel/);
  });
});
