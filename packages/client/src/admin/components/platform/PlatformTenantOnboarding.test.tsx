// @vitest-environment happy-dom
import {
  type ComponentRegistry,
  createStateStore,
  JSONUIProvider,
  type SetState,
} from "@json-render/react";
import { SITE_LOCALES } from "@noname/documents";
import { adminPlatformOnboardingSpec } from "@noname/layout-defaults/specs";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => ({
  permissions: ["releases:platform_read", "releases:platform_write"] as string[],
  operatorEmail: "operator@example.com",
}));

vi.mock("../../../platform/admin-manifest", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../platform/admin-manifest")>();
  return {
    ...actual,
    useAdminManifest: () =>
      ({
        status: "ready",
        manifest: { permissions: hoisted.permissions },
        error: null,
      }) as never,
  };
});

vi.mock("../../../auth/admin-access", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../auth/admin-access")>();
  return {
    ...actual,
    useAdminSession: () => ({
      loading: false,
      session: {
        email: hoisted.operatorEmail,
        displayName: "Platform Operator",
        permissions: hoisted.permissions,
      },
      retry: () => undefined,
    }),
  };
});

import { ADMIN_STATE } from "../../../core/admin-state";
import { handlers } from "../../../platform/handlers";
import {
  PlatformTenantOnboarding,
  type PlatformTenantOnboardingProps,
} from "./PlatformTenantOnboarding";

/**
 * Platform tenant onboarding: the only create path. These tests prove the required default-language
 * field (all supported locales/autonyms, no implicit default), the optional invitee, the typed
 * `{orgId, state, steps, invite?}` result with its Languages deep link, and that no caller can create
 * a tenant without platform write permission.
 */

type ApiCall = { url: string; method: string; body: unknown };
type StubResponse = { status?: number; body: unknown };

function ok(body: unknown, status = 200): StubResponse {
  return { status, body: { data: body } };
}

function failure(status: number, code: string, body: Record<string, unknown> = {}): StubResponse {
  return { status, body: { error: code, code, ...body } };
}

function installFetch(route: (call: ApiCall) => StubResponse | undefined): ApiCall[] {
  const calls: ApiCall[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method ?? "GET").toUpperCase();
    let body: unknown;
    if (typeof init?.body === "string") {
      try {
        body = JSON.parse(init.body);
      } catch {
        body = init.body;
      }
    }
    const call = { url, method, body };
    calls.push(call);
    const stub = route(call) ?? failure(404, "NOT_FOUND");
    const status = stub.status ?? 200;
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: new Headers(),
      json: async () => stub.body,
    } as unknown as Response;
  });
  vi.stubGlobal("fetch", fetchMock);
  return calls;
}

const panel = Object.values(adminPlatformOnboardingSpec.elements ?? {}).find(
  (element) => element.type === "PlatformTenantOnboarding",
);
const LABELS = (panel?.props ?? {}) as PlatformTenantOnboardingProps;

let container: HTMLDivElement;
let root: Root;
let store: ReturnType<typeof createStateStore>;

async function flush(): Promise<void> {
  for (let index = 0; index < 12; index += 1) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

async function renderOnboarding(): Promise<void> {
  const actionHandlers = handlers(
    () => store.set.bind(store) as unknown as SetState,
    () => store.getSnapshot(),
  );
  await act(async () => {
    root.render(
      <JSONUIProvider registry={{} as ComponentRegistry} store={store} handlers={actionHandlers}>
        <PlatformTenantOnboarding props={LABELS} emit={() => undefined} />
      </JSONUIProvider>,
    );
    await flush();
  });
}

function setInput(selector: string, value: string): void {
  act(() => {
    const element = container.querySelector<HTMLInputElement>(selector);
    if (!element) throw new Error(`input ${selector} not rendered`);
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setter?.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function selectLocale(value: string): void {
  act(() => {
    const element = container.querySelector<HTMLSelectElement>("select");
    if (!element) throw new Error("default-language select not rendered");
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set;
    setter?.call(element, value);
    element.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

async function submitForm(): Promise<void> {
  const form = container.querySelector("form");
  if (!form) throw new Error("onboarding form not rendered");
  await act(async () => {
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await flush();
  });
}

function alertText(): string {
  return container.querySelector('[role="alert"]')?.textContent ?? "";
}

const STEPS = {
  directory: { status: "done" },
  identity: { status: "pending" },
  eval_account: { status: "pending" },
  layouts: { status: "pending" },
  site_locale: { status: "pending" },
  invite: { status: "done" },
};

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  hoisted.permissions = ["releases:platform_read", "releases:platform_write"];
  store = createStateStore({});
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("PlatformTenantOnboarding", () => {
  it("renders a required default-language select with every supported locale and autonym", async () => {
    await renderOnboarding();
    const select = container.querySelector<HTMLSelectElement>("select");
    expect(select?.required).toBe(true);
    expect(select?.value).toBe("");
    const options = [...(select?.options ?? [])].map((option) => ({
      value: option.value,
      text: option.textContent ?? "",
    }));
    expect(options[0]).toEqual({ value: "", text: LABELS.defaultLocalePlaceholder });
    expect(options.slice(1)).toEqual(
      SITE_LOCALES.map((locale) => ({ value: locale.tag, text: locale.autonym })),
    );
    const email = container.querySelector<HTMLInputElement>('input[type="email"]');
    expect(email?.required).toBe(false);
    expect(container.textContent).toContain(LABELS.firstAdminEmailHint);
  });

  it("refuses to create without slug or default language and calls no API", async () => {
    const calls = installFetch(() => undefined);
    await renderOnboarding();

    await submitForm();
    expect(alertText()).toBe(LABELS.slugRequired);

    setInput('input[placeholder="yogastore"]', "acme");
    await submitForm();
    expect(alertText()).toBe(LABELS.defaultLocaleRequired);
    expect(calls.filter((call) => call.method === "POST")).toEqual([]);

    selectLocale("fr-CA");
    setInput('input[placeholder="yogastore"]', "");
    await submitForm();
    expect(alertText()).toBe(LABELS.slugRequired);
    expect(calls.filter((call) => call.method === "POST")).toEqual([]);
  });

  it("creates with slug, default locale, idempotency key and optional invitee, then shows the typed result", async () => {
    const calls = installFetch((call) => {
      if (call.method === "POST" && call.url === "/api/platform/tenants") {
        return ok(
          {
            orgId: "org-1",
            state: "in_progress",
            steps: STEPS,
            invite: {
              email: "admin@example.com",
              status: "invited",
              userId: "user-1",
              emailDelivered: true,
            },
          },
          202,
        );
      }
      if (call.method === "GET" && call.url === "/api/platform/tenants") {
        return ok({ tenants: [] });
      }
      return undefined;
    });
    await renderOnboarding();
    setInput('input[placeholder="yogastore"]', "Acme");
    selectLocale("fr-CA");
    setInput('input[type="email"]', "admin@example.com");
    await submitForm();

    const create = calls.find(
      (call) => call.method === "POST" && call.url === "/api/platform/tenants",
    );
    expect(create?.body).toMatchObject({
      slug: "acme",
      defaultLocale: "fr-CA",
      inviteeEmail: "admin@example.com",
    });
    expect((create?.body as { idempotencyKey?: string } | undefined)?.idempotencyKey).toMatch(
      /^onboarding:acme:/,
    );
    // The typed result lands in state (no longer discarded).
    expect(store.get(ADMIN_STATE.platformOnboarding.result)).toMatchObject({
      orgId: "org-1",
      state: "in_progress",
      slug: "acme",
      defaultLocale: "fr-CA",
      invite: { email: "admin@example.com", status: "invited", emailDelivered: true },
    });
    expect(store.get(ADMIN_STATE.platformOnboarding.loading)).toBe(false);

    // Result: org id, state, steps (with the locale step label), invite result and both links.
    expect(container.textContent).toContain(LABELS.resultTitle);
    expect(container.textContent).toContain("org-1");
    expect(container.textContent).toContain(LABELS.stateInProgressLabel);
    expect(container.textContent).toContain(LABELS.stepSiteLocaleLabel);
    expect(container.textContent).toContain(LABELS.stepDoneLabel);
    expect(container.textContent).toContain(
      LABELS.inviteInvitedTemplate.replace("{email}", "admin@example.com"),
    );
    expect(container.textContent).toContain(LABELS.inviteEmailDeliveredLabel);
    expect(container.querySelector('a[href="/admin/platform?tenant=org-1"]')?.textContent).toBe(
      LABELS.tenantLanguagesLinkLabel,
    );
    expect(container.querySelector('a[href="/admin/platform"]')?.textContent).toBe(
      LABELS.tenantListLinkLabel,
    );
    // The form was cleared for the next onboarding.
    expect(container.querySelector<HTMLInputElement>("input")?.value).toBe("");
    expect(container.querySelector<HTMLSelectElement>("select")?.value).toBe("");
  });

  it("omits the invitee when the optional email is blank and does not invent an invite section", async () => {
    const calls = installFetch((call) => {
      if (call.method === "POST" && call.url === "/api/platform/tenants") {
        return ok({
          orgId: "org-2",
          state: "pending",
          steps: { directory: { status: "pending" } },
        });
      }
      if (call.method === "GET" && call.url === "/api/platform/tenants") return ok({ tenants: [] });
      return undefined;
    });
    await renderOnboarding();
    setInput('input[placeholder="yogastore"]', "beta");
    selectLocale("de-DE");
    await submitForm();

    const create = calls.find((call) => call.method === "POST");
    expect(create?.body).toEqual({
      slug: "beta",
      defaultLocale: "de-DE",
      idempotencyKey: expect.stringMatching(/^onboarding:beta:/),
    });
    expect(create?.body).not.toHaveProperty("inviteeEmail");
    expect(container.textContent).not.toContain(LABELS.inviteResultTitle);
    expect(container.querySelector('a[href="/admin/platform?tenant=org-2"]')).not.toBeNull();
  });

  it("reports a failed invite without losing the created tenant", async () => {
    installFetch((call) => {
      if (call.method === "POST" && call.url === "/api/platform/tenants") {
        return ok(
          {
            orgId: "org-3",
            state: "pending",
            steps: { site_locale: { status: "pending" } },
            invite: { email: "admin@example.com", status: "failed", emailDelivered: false },
          },
          202,
        );
      }
      if (call.method === "GET" && call.url === "/api/platform/tenants") return ok({ tenants: [] });
      return undefined;
    });
    await renderOnboarding();
    setInput('input[placeholder="yogastore"]', "gamma");
    selectLocale("en-US");
    setInput('input[type="email"]', "admin@example.com");
    await submitForm();

    expect(container.textContent).toContain("org-3");
    expect(container.textContent).toContain(
      LABELS.inviteFailedTemplate.replace("{email}", "admin@example.com"),
    );
    expect(container.textContent).toContain(LABELS.inviteEmailNotDeliveredMessage);
    expect(container.querySelector('a[href="/admin/platform?tenant=org-3"]')).not.toBeNull();
  });

  it("refuses the operator's own email as the invitee without an API call", async () => {
    const calls = installFetch(() => undefined);
    await renderOnboarding();
    setInput('input[placeholder="yogastore"]', "acme");
    selectLocale("fr-CA");
    // Case/whitespace-insensitive, matching the server's normalized comparison.
    setInput('input[type="email"]', " Operator@Example.com ");
    await submitForm();

    expect(alertText()).toBe(LABELS.firstAdminEmailSelfMessage);
    expect(calls.filter((call) => call.method === "POST")).toEqual([]);
    expect(store.get(ADMIN_STATE.platformOnboarding.result)).toBeUndefined();
  });

  it("surfaces a server refusal with the panel's create-failed copy", async () => {
    const calls = installFetch((call) => {
      if (call.method === "POST" && call.url === "/api/platform/tenants") {
        return failure(409, "TENANT_SLUG_TAKEN", { error: "That slug is already taken." });
      }
      return undefined;
    });
    await renderOnboarding();
    setInput('input[placeholder="yogastore"]', "yogastore");
    selectLocale("en-US");
    await submitForm();

    expect(calls.filter((call) => call.method === "POST")).toHaveLength(1);
    expect(alertText()).toBe("That slug is already taken.");
    expect(store.get(ADMIN_STATE.platformOnboarding.result)).toBeNull();
    expect(store.get(ADMIN_STATE.platformOnboarding.error)).toBe("That slug is already taken.");
  });

  it("is inert without platform write permission (no create bypass)", async () => {
    hoisted.permissions = ["releases:platform_read"];
    const calls = installFetch((call) => {
      if (call.method === "GET" && call.url === "/api/platform/tenants") return ok({ tenants: [] });
      return undefined;
    });
    await renderOnboarding();

    expect(alertText()).toBe(LABELS.noPermissionMessage);
    expect(container.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(
      true,
    );
    setInput('input[placeholder="yogastore"]', "acme");
    selectLocale("fr-CA");
    await submitForm();
    expect(calls.filter((call) => call.method === "POST")).toEqual([]);
    expect(store.get(ADMIN_STATE.platformOnboarding.result)).toBeUndefined();
  });
});
