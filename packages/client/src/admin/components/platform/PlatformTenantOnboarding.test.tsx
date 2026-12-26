// @vitest-environment happy-dom
import {
  type ComponentRegistry,
  createStateStore,
  JSONUIProvider,
  type SetState,
} from "@json-render/react";
import { parseComponentProps } from "@noname/catalog";
import { SITE_LOCALES } from "@noname/documents";
import { platformOnboardingLabels } from "@noname/layout-defaults";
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

import { PLATFORM_ERROR_CODES } from "../../../core/actions/platform";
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

async function renderOnboarding(
  labels: PlatformTenantOnboardingProps = LABELS,
  seed?: (target: ReturnType<typeof createStateStore>) => void,
): Promise<void> {
  store = createStateStore({});
  seed?.(store);
  const actionHandlers = handlers(
    () => store.set.bind(store) as unknown as SetState,
    () => store.getSnapshot(),
  );
  await act(async () => {
    root.render(
      <JSONUIProvider registry={{} as ComponentRegistry} store={store} handlers={actionHandlers}>
        <PlatformTenantOnboarding props={labels} emit={() => undefined} />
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
  // Click the real submit button: with `noValidate` the browser dispatches submit even when fields
  // are empty, so the field alerts render instead of a native required bubble.
  const submit = container.querySelector<HTMLButtonElement>('button[type="submit"]');
  if (!submit) throw new Error("onboarding submit button not rendered");
  await act(async () => {
    submit.click();
    await flush();
  });
}

function alertText(): string {
  return container.querySelector('[role="alert"]')?.textContent ?? "";
}

function button(text: string): HTMLButtonElement {
  const found = [...container.querySelectorAll("button")].find(
    (candidate) => candidate.textContent?.trim() === text,
  );
  if (!found) throw new Error(`button ${text} not rendered`);
  return found;
}

const STEPS = {
  directory: { status: "done" },
  identity: { status: "pending" },
  eval_account: { status: "pending" },
  layouts: { status: "pending" },
  site_locale: { status: "pending" },
  invite: { status: "done" },
};

/** A provisioning-record GET fixture (`GET /api/platform/tenants/:orgId/provisioning`). */
function provisioningRecord(
  orgId: string,
  slug: string,
  defaultLocale: string | null,
  overrides: Record<string, unknown> = {},
) {
  return {
    orgId,
    slug,
    idempotencyKey: "key",
    state: "in_progress",
    steps: STEPS,
    defaultLocale,
    requestedBy: "operator-1",
    attempts: 1,
    lastError: null,
    createdAt: "2026-12-24T10:00:00.000Z",
    updatedAt: "2026-12-24T10:00:00.000Z",
    finishedAt: null,
    ...overrides,
  };
}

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
    expect(container.querySelector("form")?.noValidate).toBe(true);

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
            // The fresh 202 snapshot: steps are still running and only the first one is known.
            state: "pending",
            steps: { directory: { status: "pending" } },
            invite: {
              email: "admin@example.com",
              status: "invited",
              userId: "user-1",
              emailQueued: true,
            },
          },
          202,
        );
      }
      if (call.method === "GET" && call.url === "/api/platform/tenants/org-1/provisioning") {
        return ok(
          provisioningRecord("org-1", "acme", "fr-CA", {
            state: "in_progress",
            steps: {
              directory: { status: "done" },
              identity: { status: "done" },
              eval_account: { status: "pending" },
              layouts: { status: "pending" },
              site_locale: { status: "pending" },
              invite: { status: "done" },
            },
          }),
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
    // The follow-up provisioning read ran and the result landed in state (create response + read).
    expect(calls.some((call) => call.url === "/api/platform/tenants/org-1/provisioning")).toBe(
      true,
    );
    expect(store.get(ADMIN_STATE.platformOnboarding.result)).toMatchObject({
      orgId: "org-1",
      state: "in_progress",
      steps: {
        identity: { status: "done" },
        site_locale: { status: "pending" },
        eval_account: { status: "pending" },
      },
      slug: "acme",
      defaultLocale: "fr-CA",
      defaultLocaleConfirmed: true,
      provisioningReadFailed: false,
      invite: { email: "admin@example.com", status: "invited", emailQueued: true },
    });
    expect(store.get(ADMIN_STATE.platformOnboarding.loading)).toBe(false);

    // Result: org id, server-confirmed state/default, canonical step order, invite result and links.
    expect(container.textContent).toContain(LABELS.resultTitle);
    expect(container.textContent).toContain("org-1");
    expect(container.textContent).toContain(LABELS.stateInProgressLabel);
    expect(container.textContent).toContain(LABELS.stepSiteLocaleLabel);
    expect(container.textContent).toContain(LABELS.stepDoneLabel);
    expect(container.textContent).toContain("Français (Canada) (fr-CA)");
    expect(container.textContent).not.toContain(LABELS.provisioningReadFailedMessage);
    const text = container.textContent ?? "";
    const order = [
      LABELS.stepDirectoryLabel,
      LABELS.stepIdentityLabel,
      LABELS.stepEvalAccountLabel,
      LABELS.stepLayoutsLabel,
      LABELS.stepSiteLocaleLabel,
      LABELS.stepNotificationTemplatesLabel ??
        platformOnboardingLabels.stepNotificationTemplatesLabel,
      LABELS.stepInviteLabel,
    ].map((label) => text.indexOf(label));
    expect(order.every((index, i) => index >= 0 && (i === 0 || index > order[i - 1]!))).toBe(true);
    expect(container.textContent).toContain(
      LABELS.inviteInvitedTemplate.replace("{email}", "admin@example.com"),
    );
    expect(container.textContent).toContain(LABELS.inviteEmailQueuedLabel);
    expect(container.textContent).not.toContain("delivered");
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

  it("keeps an old published panel valid without the optional notification-template label and falls back to it", async () => {
    const { stepNotificationTemplatesLabel: _omitted, ...OLD_LABELS } = LABELS;
    // A panel published before the prop existed still satisfies the catalog schema (optional prop).
    expect(parseComponentProps("PlatformTenantOnboarding", OLD_LABELS).ok).toBe(true);
    installFetch((call) => {
      if (call.method === "POST" && call.url === "/api/platform/tenants") {
        return ok({ orgId: "org-12", state: "pending", steps: {} }, 202);
      }
      if (call.method === "GET" && call.url === "/api/platform/tenants/org-12/provisioning") {
        return ok(
          provisioningRecord("org-12", "lambda", "fr-CA", {
            state: "ready",
            steps: {
              directory: { status: "done" },
              site_locale: { status: "done" },
              notification_templates: { status: "done" },
              invite: { status: "done" },
            },
          }),
        );
      }
      if (call.method === "GET" && call.url === "/api/platform/tenants") return ok({ tenants: [] });
      return undefined;
    });
    await renderOnboarding(OLD_LABELS);
    setInput('input[placeholder="yogastore"]', "lambda");
    selectLocale("fr-CA");
    await submitForm();

    const text = container.textContent ?? "";
    expect(text).toContain(platformOnboardingLabels.stepNotificationTemplatesLabel);
    // The raw step key never leaks into the console; the ordered list places the new step between
    // site_locale and invite for old panels too.
    expect(text).not.toContain("notification_templates");
    const order = [
      OLD_LABELS.stepDirectoryLabel,
      OLD_LABELS.stepIdentityLabel,
      OLD_LABELS.stepEvalAccountLabel,
      OLD_LABELS.stepLayoutsLabel,
      OLD_LABELS.stepSiteLocaleLabel,
      platformOnboardingLabels.stepNotificationTemplatesLabel,
      OLD_LABELS.stepInviteLabel,
    ].map((label) => text.indexOf(label));
    expect(order.every((index, i) => index >= 0 && (i === 0 || index > order[i - 1]!))).toBe(true);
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
      if (call.method === "GET" && call.url === "/api/platform/tenants/org-2/provisioning") {
        return ok(
          provisioningRecord("org-2", "beta", "de-DE", {
            state: "pending",
            steps: { directory: { status: "done" }, identity: { status: "pending" } },
          }),
        );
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
    expect(container.textContent).toContain("Deutsch (Deutschland) (de-DE)");
    // No invitee → no "Inviting the first admin" row.
    expect(container.textContent).not.toContain(LABELS.stepInviteLabel);
  });

  it("reports a failed invite without losing the created tenant", async () => {
    installFetch((call) => {
      if (call.method === "POST" && call.url === "/api/platform/tenants") {
        return ok(
          {
            orgId: "org-3",
            state: "pending",
            steps: { site_locale: { status: "pending" } },
            invite: { email: "admin@example.com", status: "failed" },
          },
          202,
        );
      }
      if (call.method === "GET" && call.url === "/api/platform/tenants/org-3/provisioning") {
        return ok(
          provisioningRecord("org-3", "gamma", "en-US", {
            state: "pending",
            steps: {
              directory: { status: "done" },
              identity: { status: "pending" },
              eval_account: { status: "pending" },
              layouts: { status: "pending" },
              site_locale: { status: "pending" },
            },
          }),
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
    expect(container.textContent).not.toContain(LABELS.inviteEmailQueuedLabel);
    expect(container.textContent).not.toContain(LABELS.inviteEmailNotQueuedMessage);
    expect(container.querySelector('a[href="/admin/platform?tenant=org-3"]')).not.toBeNull();
    expect(container.textContent).not.toContain(LABELS.provisioningReadFailedMessage);
    // The create's failed invite is the invite step's status when the record carries no invite step.
    expect(container.textContent).toContain(LABELS.stepInviteLabel);
    expect(container.textContent).toContain(LABELS.stepFailedLabel);
  });

  it("shows the not-queued note when the invite email was not queued (never claims delivery)", async () => {
    installFetch((call) => {
      if (call.method === "POST" && call.url === "/api/platform/tenants") {
        return ok(
          {
            orgId: "org-8",
            state: "pending",
            steps: { directory: { status: "pending" } },
            invite: { email: "admin@example.com", status: "invited", emailQueued: false },
          },
          202,
        );
      }
      if (call.method === "GET" && call.url === "/api/platform/tenants/org-8/provisioning") {
        return ok(provisioningRecord("org-8", "eta", "fr-CA"));
      }
      if (call.method === "GET" && call.url === "/api/platform/tenants") return ok({ tenants: [] });
      return undefined;
    });
    await renderOnboarding();
    setInput('input[placeholder="yogastore"]', "eta");
    selectLocale("fr-CA");
    setInput('input[type="email"]', "admin@example.com");
    await submitForm();

    expect(container.textContent).toContain(
      LABELS.inviteInvitedTemplate.replace("{email}", "admin@example.com"),
    );
    expect(container.textContent).toContain(LABELS.inviteEmailNotQueuedMessage);
    expect(container.textContent).not.toContain(LABELS.inviteEmailQueuedLabel);
    expect(container.textContent).not.toContain("delivered");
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

  it("falls back to the create snapshot and submitted default with an explicit note when the provisioning read fails", async () => {
    const calls = installFetch((call) => {
      if (call.method === "POST" && call.url === "/api/platform/tenants") {
        return ok(
          {
            orgId: "org-4",
            state: "in_progress",
            steps: { directory: { status: "done" } },
          },
          202,
        );
      }
      if (call.method === "GET" && call.url === "/api/platform/tenants/org-4/provisioning") {
        return failure(500, "INTERNAL_ERROR", { error: "provisioning read failed" });
      }
      if (call.method === "GET" && call.url === "/api/platform/tenants") return ok({ tenants: [] });
      return undefined;
    });
    await renderOnboarding();
    setInput('input[placeholder="yogastore"]', "delta");
    selectLocale("fr-CA");
    await submitForm();

    expect(calls.some((call) => call.url === "/api/platform/tenants/org-4/provisioning")).toBe(
      true,
    );
    expect(store.get(ADMIN_STATE.platformOnboarding.result)).toMatchObject({
      orgId: "org-4",
      state: "in_progress",
      steps: { directory: { status: "done" } },
      defaultLocale: "fr-CA",
      defaultLocaleConfirmed: false,
      provisioningReadFailed: true,
    });
    // The create landed; the failed follow-up read is a note, not a failed create.
    expect(alertText()).toBe("");
    expect(container.textContent).toContain(LABELS.provisioningReadFailedMessage);
    expect(container.textContent).toContain("Français (Canada) (fr-CA)");
    // Steps absent from the create snapshot still render in canonical order as pending.
    expect(container.textContent).toContain(LABELS.stepSiteLocaleLabel);
    expect(container.textContent).toContain(LABELS.stepPendingLabel);
    // No invitee was submitted → no invite row.
    expect(container.textContent).not.toContain(LABELS.stepInviteLabel);
  });

  it("shows a note when the provisioning record has no confirmed default yet", async () => {
    installFetch((call) => {
      if (call.method === "POST" && call.url === "/api/platform/tenants") {
        return ok(
          {
            orgId: "org-7",
            state: "pending",
            steps: { directory: { status: "pending" } },
          },
          202,
        );
      }
      if (call.method === "GET" && call.url === "/api/platform/tenants/org-7/provisioning") {
        return ok(
          provisioningRecord("org-7", "zeta", null, {
            state: "pending",
            steps: {
              directory: { status: "done" },
              identity: { status: "pending" },
            },
          }),
        );
      }
      if (call.method === "GET" && call.url === "/api/platform/tenants") return ok({ tenants: [] });
      return undefined;
    });
    await renderOnboarding();
    setInput('input[placeholder="yogastore"]', "zeta");
    selectLocale("fr-CA");
    await submitForm();

    expect(store.get(ADMIN_STATE.platformOnboarding.result)).toMatchObject({
      orgId: "org-7",
      defaultLocale: "fr-CA",
      defaultLocaleConfirmed: false,
      provisioningReadFailed: false,
    });
    // The read succeeded, so the read-failure note is not shown; the unconfirmed-default note is.
    expect(container.textContent).toContain(LABELS.defaultLocaleUnconfirmedMessage);
    expect(container.textContent).not.toContain(LABELS.provisioningReadFailedMessage);
    expect(container.textContent).toContain("Français (Canada) (fr-CA)");
  });

  it("rejects a malformed optional invitee email without an API call", async () => {
    const calls = installFetch(() => undefined);
    await renderOnboarding();
    setInput('input[placeholder="yogastore"]', "acme");
    selectLocale("fr-CA");
    setInput('input[type="email"]', "not-an-email");
    await submitForm();

    expect(alertText()).toBe(LABELS.firstAdminEmailInvalidMessage);
    expect(calls.filter((call) => call.method === "POST")).toEqual([]);
    expect(store.get(ADMIN_STATE.platformOnboarding.result)).toBeUndefined();
  });

  it("reuses the same idempotency key when retrying the same submission and generates a new key after a landed result", async () => {
    let posts = 0;
    const calls = installFetch((call) => {
      if (call.method === "POST" && call.url === "/api/platform/tenants") {
        posts += 1;
        if (posts === 1) {
          return failure(503, "SERVICE_UNAVAILABLE", { error: "temporary failure" });
        }
        return ok(
          {
            orgId: "org-5",
            state: "pending",
            steps: { directory: { status: "pending" } },
          },
          202,
        );
      }
      if (call.method === "GET" && call.url === "/api/platform/tenants/org-5/provisioning") {
        return ok(provisioningRecord("org-5", "acme", "fr-CA"));
      }
      if (call.method === "GET" && call.url === "/api/platform/tenants") return ok({ tenants: [] });
      return undefined;
    });
    await renderOnboarding();
    setInput('input[placeholder="yogastore"]', "acme");
    selectLocale("fr-CA");
    await submitForm();
    expect(alertText()).toBe("temporary failure");

    // Retry the same fields: the attempt keeps its key so the server treats it as a replay.
    await submitForm();
    expect(store.get(ADMIN_STATE.platformOnboarding.error)).toBeNull();

    // The landed result cleared the form; a fresh submission is a new attempt with a new key.
    setInput('input[placeholder="yogastore"]', "acme");
    selectLocale("fr-CA");
    await submitForm();
    const keys = calls
      .filter((call) => call.method === "POST")
      .map((call) => (call.body as { idempotencyKey: string }).idempotencyKey);
    expect(keys).toHaveLength(3);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
  });

  it("falls back to the link constants when behavior-path and link-label props are absent", async () => {
    const {
      tenantListHref: _tenantListHref,
      tenantListLinkLabel: _tenantListLinkLabel,
      tenantLanguagesHrefTemplate: _tenantLanguagesHrefTemplate,
      tenantLanguagesLinkLabel: _tenantLanguagesLinkLabel,
      ...LEGACY_ONBOARDING_LABELS
    } = LABELS;
    installFetch((call) => {
      if (call.method === "POST" && call.url === "/api/platform/tenants") {
        return ok(
          {
            orgId: "org-6",
            state: "pending",
            steps: { directory: { status: "pending" } },
          },
          202,
        );
      }
      if (call.method === "GET" && call.url === "/api/platform/tenants/org-6/provisioning") {
        return ok(provisioningRecord("org-6", "epsilon", "en-US"));
      }
      if (call.method === "GET" && call.url === "/api/platform/tenants") return ok({ tenants: [] });
      return undefined;
    });
    await renderOnboarding(LEGACY_ONBOARDING_LABELS);
    setInput('input[placeholder="yogastore"]', "epsilon");
    selectLocale("en-US");
    await submitForm();

    const languages = container.querySelector('a[href="/admin/platform?tenant=org-6"]');
    expect(languages?.textContent).toBe("Open Languages for this tenant");
    const list = container.querySelector('a[href="/admin/platform"]');
    expect(list?.textContent).toBe("Back to tenants");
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

  it("refreshes a failed onboarding result to the current steps, state and confirmed default", async () => {
    let provisioningCalls = 0;
    const calls = installFetch((call) => {
      if (call.method === "POST" && call.url === "/api/platform/tenants") {
        return ok(
          {
            orgId: "org-9",
            state: "failed",
            steps: { directory: { status: "done" }, identity: { status: "failed" } },
          },
          202,
        );
      }
      if (call.method === "GET" && call.url === "/api/platform/tenants/org-9/provisioning") {
        provisioningCalls += 1;
        return ok(
          provisioningCalls === 1
            ? provisioningRecord("org-9", "theta", "fr-CA", {
                state: "failed",
                steps: {
                  directory: { status: "done" },
                  identity: { status: "failed" },
                  eval_account: { status: "pending" },
                  layouts: { status: "pending" },
                  site_locale: { status: "pending" },
                },
              })
            : provisioningRecord("org-9", "theta", "fr-CA", {
                state: "ready",
                steps: {
                  directory: { status: "done" },
                  identity: { status: "done" },
                  eval_account: { status: "done" },
                  layouts: { status: "done" },
                  site_locale: { status: "done" },
                },
              }),
        );
      }
      if (call.method === "GET" && call.url === "/api/platform/tenants") return ok({ tenants: [] });
      return undefined;
    });
    await renderOnboarding();
    setInput('input[placeholder="yogastore"]', "theta");
    selectLocale("fr-CA");
    await submitForm();

    // The create-time read is a transient failure; the operator sees it and can refresh.
    expect(store.get(ADMIN_STATE.platformOnboarding.result)).toMatchObject({ state: "failed" });
    expect(container.textContent).toContain(LABELS.stateFailedLabel);
    expect(container.textContent).toContain(LABELS.stepFailedLabel);

    await act(async () => {
      button(LABELS.refreshStatusLabel).click();
      await flush();
    });

    expect(
      calls.filter((call) => call.url === "/api/platform/tenants/org-9/provisioning"),
    ).toHaveLength(2);
    expect(store.get(ADMIN_STATE.platformOnboarding.refreshed)).toMatchObject({ state: "ready" });
    expect(container.textContent).toContain(LABELS.stateReadyLabel);
    expect(container.textContent).toContain("Français (Canada) (fr-CA)");
    expect(container.textContent).not.toContain(LABELS.stateFailedLabel);
    // The refreshed steps replace the stale snapshot: every step is done, identity no longer failed.
    expect(container.textContent).not.toContain(LABELS.stepFailedLabel);
    expect(button(LABELS.refreshStatusLabel).disabled).toBe(false);
  });

  it("keeps the current result when a refresh fails and reports the failure", async () => {
    let provisioningCalls = 0;
    installFetch((call) => {
      if (call.method === "POST" && call.url === "/api/platform/tenants") {
        return ok(
          { orgId: "org-10", state: "in_progress", steps: { directory: { status: "done" } } },
          202,
        );
      }
      if (call.method === "GET" && call.url === "/api/platform/tenants/org-10/provisioning") {
        provisioningCalls += 1;
        if (provisioningCalls === 1) {
          return ok(provisioningRecord("org-10", "iota", "fr-CA", { state: "in_progress" }));
        }
        return failure(500, "INTERNAL_ERROR", { error: "Refresh unavailable" });
      }
      if (call.method === "GET" && call.url === "/api/platform/tenants") return ok({ tenants: [] });
      return undefined;
    });
    await renderOnboarding();
    setInput('input[placeholder="yogastore"]', "iota");
    selectLocale("fr-CA");
    await submitForm();

    expect(container.textContent).toContain("org-10");
    expect(container.textContent).toContain(LABELS.stateInProgressLabel);
    await act(async () => {
      button(LABELS.refreshStatusLabel).click();
      await flush();
    });

    expect(alertText()).toBe("Refresh unavailable");
    // The previous overlay/result stays visible; the error is separate.
    expect(container.textContent).toContain("org-10");
    expect(container.textContent).toContain(LABELS.stateInProgressLabel);
    // The create result is untouched; the failed refresh never overwrote it or wrote an overlay.
    expect(store.get(ADMIN_STATE.platformOnboarding.result)).toMatchObject({
      state: "in_progress",
    });
    expect(store.get(ADMIN_STATE.platformOnboarding.refreshed)).toBeNull();
  });

  it("maps the stable refresh-error code to the panel's refresh-failed copy", async () => {
    const result = {
      orgId: "org-11",
      state: "in_progress",
      steps: { directory: { status: "done" } },
      slug: "kappa",
      defaultLocale: "fr-CA",
      defaultLocaleConfirmed: true,
      provisioningReadFailed: false,
      createdAt: 1,
    } as const;
    await renderOnboarding(LABELS, (target) => {
      target.set(ADMIN_STATE.platformOnboarding.result, result);
      target.set(ADMIN_STATE.platformOnboarding.refreshError, PLATFORM_ERROR_CODES.refresh);
    });

    expect(alertText()).toBe(LABELS.refreshFailedMessage);
    expect(container.textContent).toContain("org-11");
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
