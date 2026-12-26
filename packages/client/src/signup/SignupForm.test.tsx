// @vitest-environment happy-dom
import {
  type ComponentRegistry,
  createStateStore,
  JSONUIProvider,
  type SetState,
} from "@json-render/react";
import { DEFAULT_SIGNUP_FORM_VIEWS } from "@noname/catalog";
import { SITE_LOCALES } from "@noname/documents";
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN_STATE } from "../core/admin-state";
import { handlers } from "../platform/handlers";
import { SignupForm, type SignupFormProps } from "./SignupForm";

/**
 * First real interaction tests for the public signup form.
 *
 * The form is rendered through the production catalog handlers with `fetch` stubbed at the API boundary —
 * the same wiring the platform page uses. That proves three things a static render cannot: the required
 * default-language field is part of the payload, every request goes through a catalog action (the action
 * outcome lands in `$state`), and the state machine resumes/retries/polls through those actions.
 */

type ApiCall = { url: string; method: string; body: unknown };
type StubResponse = { status?: number; body: unknown };
type StubResult = StubResponse | Promise<StubResponse>;

function ok(body: unknown): StubResponse {
  return { status: 200, body: { data: body } };
}

function failure(status: number, code: string, body: Record<string, unknown> = {}): StubResponse {
  return { status, body: { error: code, code, ...body } };
}

function installFetch(route: (call: ApiCall) => StubResult | undefined): ApiCall[] {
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
    const stub = (await route(call)) ?? failure(404, "NOT_FOUND");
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

const BASE_PROPS: SignupFormProps = {
  views: DEFAULT_SIGNUP_FORM_VIEWS,
  loginHref: "/login",
  pollIntervalMs: 10,
  slugSuffix: "",
};

let container: HTMLDivElement;
let root: Root;
let store: ReturnType<typeof createStateStore>;

async function flush(): Promise<void> {
  for (let index = 0; index < 10; index += 1) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

async function wait(ms: number): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
    await flush();
  });
}

async function renderForm(strict = false): Promise<void> {
  store = createStateStore({});
  const actionHandlers = handlers(
    () => store.set.bind(store) as unknown as SetState,
    () => store.getSnapshot(),
  );
  const form = <SignupForm props={BASE_PROPS} emit={() => undefined} />;
  await act(async () => {
    root.render(
      <JSONUIProvider registry={{} as ComponentRegistry} store={store} handlers={actionHandlers}>
        {strict ? <StrictMode>{form}</StrictMode> : form}
      </JSONUIProvider>,
    );
    await flush();
  });
}

function input(selector: string): HTMLInputElement {
  const found = container.querySelector<HTMLInputElement>(selector);
  if (!found) throw new Error(`input ${selector} not rendered`);
  return found;
}

function setInput(selector: string, value: string): void {
  act(() => {
    const element = input(selector);
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setter?.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function selectLocale(value: string): void {
  act(() => {
    const element = container.querySelector<HTMLSelectElement>("#signup-default-locale");
    if (!element) throw new Error("default-language select not rendered");
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set;
    setter?.call(element, value);
    element.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

async function submitForm(): Promise<void> {
  // Click the real submit button: with `noValidate` the browser dispatches submit even when fields
  // are empty, which is the path that must reach our field alerts (a synthetic submit event would
  // skip native constraint validation entirely and hide that bug).
  const submit = container.querySelector<HTMLButtonElement>('button[type="submit"]');
  if (!submit) throw new Error("signup submit button not rendered");
  await act(async () => {
    submit.click();
    await flush();
  });
}

function button(text: string): HTMLButtonElement {
  const found = [...container.querySelectorAll("button")].find(
    (candidate) => candidate.textContent?.trim() === text,
  );
  if (!found) throw new Error(`button ${text} not rendered`);
  return found;
}

function alertText(): string {
  return container.querySelector('[role="alert"]')?.textContent ?? "";
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  sessionStorage.clear();
  window.history.replaceState({}, "", "/signup");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("SignupForm", () => {
  it("renders a required default-language select with every supported locale and no implicit default", async () => {
    await renderForm();
    const select = container.querySelector<HTMLSelectElement>("#signup-default-locale");
    expect(select).not.toBeNull();
    expect(select?.required).toBe(true);
    expect(select?.value).toBe("");
    const options = [...(select?.options ?? [])].map((option) => ({
      value: option.value,
      text: option.textContent ?? "",
    }));
    expect(options[0]).toEqual({
      value: "",
      text: DEFAULT_SIGNUP_FORM_VIEWS.request.fields.defaultLocalePlaceholder,
    });
    expect(options.slice(1)).toEqual(
      SITE_LOCALES.map((locale) => ({ value: locale.tag, text: locale.autonym })),
    );
  });

  it("refuses to submit without a default language and calls no API", async () => {
    const calls = installFetch(() => undefined);
    await renderForm();
    setInput("#signup-email", "owner@example.com");
    setInput("#signup-slug", "acme");
    await submitForm();

    expect(calls).toEqual([]);
    expect(alertText()).toBe(DEFAULT_SIGNUP_FORM_VIEWS.request.fields.defaultLocaleRequired);
    expect(container.textContent).not.toContain(DEFAULT_SIGNUP_FORM_VIEWS.checkEmail.title);
  });

  it("clicking submit with empty fields renders field alerts instead of a native required block", async () => {
    const calls = installFetch(() => undefined);
    await renderForm();
    expect(container.querySelector("form")?.noValidate).toBe(true);

    await submitForm();
    expect(alertText()).toBe(DEFAULT_SIGNUP_FORM_VIEWS.request.fields.invalidEmail);

    setInput("#signup-email", "owner@example.com");
    await submitForm();
    expect(alertText()).toBe(DEFAULT_SIGNUP_FORM_VIEWS.request.fields.invalidSlug);

    setInput("#signup-slug", "acme");
    await submitForm();
    expect(alertText()).toBe(DEFAULT_SIGNUP_FORM_VIEWS.request.fields.defaultLocaleRequired);
    expect(calls).toEqual([]);
    expect(container.querySelector("#signup-default-locale")).not.toBeNull();
  });

  it("sends email, slug and the chosen default locale through the requestSignup action", async () => {
    const calls = installFetch((call) => {
      if (call.method === "POST" && call.url === "/api/signup") {
        return ok({ status: "pending_email" });
      }
      return undefined;
    });
    await renderForm();
    setInput("#signup-email", "owner@example.com");
    setInput("#signup-slug", "Acme");
    selectLocale("fr-CA");
    await submitForm();

    const request = calls.find((call) => call.method === "POST" && call.url === "/api/signup");
    expect(request?.body).toEqual({
      email: "owner@example.com",
      slug: "acme",
      defaultLocale: "fr-CA",
    });
    // The outcome is written by the catalog handler — proof the form did not call the wire layer itself.
    expect(store.get(ADMIN_STATE.signup.request)).toMatchObject({
      kind: "ok",
      value: { status: "pending_email" },
    });
    expect(container.textContent).toContain(DEFAULT_SIGNUP_FORM_VIEWS.checkEmail.title);
    expect(container.textContent).toContain("owner@example.com");
  });

  it("shows the invalid-locale label and the typed code when the server refuses the default", async () => {
    installFetch((call) => {
      if (call.method === "POST" && call.url === "/api/signup") {
        return failure(400, "SIGNUP_INVALID_LOCALE", { details: { field: "defaultLocale" } });
      }
      return undefined;
    });
    await renderForm();
    setInput("#signup-email", "owner@example.com");
    setInput("#signup-slug", "acme");
    selectLocale("fr-CA");
    await submitForm();

    expect(alertText()).toBe(DEFAULT_SIGNUP_FORM_VIEWS.request.fields.invalidLocale);
    expect(store.get(ADMIN_STATE.signup.request)).toMatchObject({
      kind: "error",
      error: { code: "SIGNUP_INVALID_LOCALE" },
    });
    expect(container.querySelector("#signup-default-locale")).not.toBeNull();
  });

  it("spends a URL verification token through the verify action, then polls status through actions", async () => {
    window.history.replaceState({}, "", "/signup?token=verify-token");
    let statusCalls = 0;
    const calls = installFetch((call) => {
      if (call.method === "POST" && call.url === "/api/signup/verify") {
        return ok({
          status: "provisioning",
          slug: "acme",
          statusToken: "status-token",
          loginUrl: "/login",
        });
      }
      if (call.method === "GET" && call.url.startsWith("/api/signup/status")) {
        statusCalls += 1;
        return ok(
          statusCalls === 1
            ? {
                status: "provisioning",
                slug: "acme",
                steps: [
                  { name: "directory", status: "done" },
                  { name: "site_locale", status: "pending" },
                  { name: "invite", status: "pending" },
                ],
                loginUrl: "/login",
                failure: null,
              }
            : {
                status: "ready",
                slug: "acme",
                steps: [
                  { name: "directory", status: "done" },
                  { name: "site_locale", status: "done" },
                  { name: "invite", status: "done" },
                ],
                loginUrl: "/login",
                failure: null,
              },
        );
      }
      return undefined;
    });

    await renderForm();
    await wait(5);
    expect(calls.find((call) => call.url === "/api/signup/verify")?.body).toEqual({
      token: "verify-token",
    });
    expect(window.location.search).toBe("");
    expect(store.get(ADMIN_STATE.signup.verify)).toMatchObject({ kind: "ok" });

    // The first poll lands on the provisioning screen with the new `site_locale` step label.
    await wait(25);
    expect(calls.some((call) => call.method === "GET" && call.url.includes("status-token"))).toBe(
      true,
    );
    expect(store.get(ADMIN_STATE.signup.status)).toMatchObject({ kind: "ok" });

    // The next poll reports ready.
    await wait(80);
    expect(container.textContent).toContain(DEFAULT_SIGNUP_FORM_VIEWS.ready.title);
    expect(container.textContent).toContain(DEFAULT_SIGNUP_FORM_VIEWS.ready.fields.cta);
    expect(store.get(ADMIN_STATE.signup.status)).toMatchObject({
      kind: "ok",
      value: { status: "ready" },
    });
  });

  it("retries a failed run through the retry action and resumes polling", async () => {
    window.history.replaceState({}, "", "/signup?token=verify-retry-token");
    let statusCalls = 0;
    const calls = installFetch((call) => {
      if (call.method === "POST" && call.url === "/api/signup/verify") {
        return ok({
          status: "provisioning",
          slug: "acme",
          statusToken: "status-token",
          loginUrl: "/login",
        });
      }
      if (call.method === "GET" && call.url.startsWith("/api/signup/status")) {
        statusCalls += 1;
        if (statusCalls === 1) {
          return ok({
            status: "failed",
            slug: "acme",
            steps: [{ name: "site_locale", status: "failed" }],
            loginUrl: "/login",
            failure: "provisioning_failed",
          });
        }
        return ok({
          status: "ready",
          slug: "acme",
          steps: [{ name: "site_locale", status: "done" }],
          loginUrl: "/login",
          failure: null,
        });
      }
      if (call.method === "POST" && call.url === "/api/signup/retry") {
        return ok({
          status: "provisioning",
          slug: "acme",
          statusToken: "status-token",
          loginUrl: "/login",
        });
      }
      return undefined;
    });

    await renderForm();
    await wait(30);
    expect(container.textContent).toContain(
      DEFAULT_SIGNUP_FORM_VIEWS.provisioning.fields.failedTitle,
    );
    expect(container.textContent).toContain(
      DEFAULT_SIGNUP_FORM_VIEWS.provisioning.fields.steps.site_locale,
    );

    await act(async () => {
      button(DEFAULT_SIGNUP_FORM_VIEWS.provisioning.fields.retry).click();
      await flush();
    });
    expect(calls.find((call) => call.url === "/api/signup/retry")?.body).toEqual({
      statusToken: "status-token",
    });
    expect(store.get(ADMIN_STATE.signup.retry)).toMatchObject({ kind: "ok" });

    await wait(80);
    expect(container.textContent).toContain(DEFAULT_SIGNUP_FORM_VIEWS.ready.title);
  });

  it("requests the v2 step vocabulary, labels notification_templates and falls back for a future step name", async () => {
    window.history.replaceState({}, "", "/signup?token=verify-agent-v2-token");
    const calls = installFetch((call) => {
      if (call.method === "POST" && call.url === "/api/signup/verify") {
        return ok({
          status: "provisioning",
          slug: "acme",
          statusToken: "status-token",
          loginUrl: "/login",
        });
      }
      if (call.method === "GET" && call.url.startsWith("/api/signup/status")) {
        return ok({
          status: "provisioning",
          slug: "acme",
          steps: [
            { name: "directory", status: "done" },
            { name: "notification_templates", status: "done" },
            { name: "future_step_name", status: "pending" },
          ],
          loginUrl: "/login",
          failure: null,
        });
      }
      return undefined;
    });

    await renderForm();
    await wait(60);

    const statusCall = calls.find(
      (call) => call.method === "GET" && call.url.startsWith("/api/signup/status"),
    );
    expect(statusCall?.url).toContain("token=status-token");
    expect(statusCall?.url).toContain("steps=v2");
    const rows = [...container.querySelectorAll("ol li")];
    expect(rows.map((row) => row.querySelector("span")?.textContent)).toEqual([
      DEFAULT_SIGNUP_FORM_VIEWS.provisioning.fields.steps.directory,
      DEFAULT_SIGNUP_FORM_VIEWS.provisioning.fields.steps.notification_templates,
      // A future name has no label key: the row uses the general status copy instead of rendering blank.
      DEFAULT_SIGNUP_FORM_VIEWS.provisioning.fields.status,
    ]);
    expect(rows.map((row) => row.querySelectorAll("span")[1]?.textContent)).toEqual([
      DEFAULT_SIGNUP_FORM_VIEWS.provisioning.fields.stepDone,
      DEFAULT_SIGNUP_FORM_VIEWS.provisioning.fields.stepDone,
      DEFAULT_SIGNUP_FORM_VIEWS.provisioning.fields.stepPending,
    ]);
  });

  it("renders the legacy six-step payload an old server returns after the v2 request", async () => {
    window.history.replaceState({}, "", "/signup?token=verify-old-server-token");
    installFetch((call) => {
      if (call.method === "POST" && call.url === "/api/signup/verify") {
        return ok({
          status: "provisioning",
          slug: "acme",
          statusToken: "status-token",
          loginUrl: "/login",
        });
      }
      if (call.method === "GET" && call.url.startsWith("/api/signup/status")) {
        // An old server ignores `?steps=v2` and answers the frozen six-step vocabulary.
        return ok({
          status: "provisioning",
          slug: "acme",
          steps: [
            { name: "directory", status: "done" },
            { name: "identity", status: "pending" },
            { name: "eval_account", status: "pending" },
            { name: "layouts", status: "pending" },
            { name: "site_locale", status: "pending" },
            { name: "invite", status: "pending" },
          ],
          loginUrl: "/login",
          failure: null,
        });
      }
      return undefined;
    });

    await renderForm();
    await wait(60);

    const rows = [...container.querySelectorAll("ol li")];
    expect(rows.map((row) => row.querySelector("span")?.textContent)).toEqual([
      DEFAULT_SIGNUP_FORM_VIEWS.provisioning.fields.steps.directory,
      DEFAULT_SIGNUP_FORM_VIEWS.provisioning.fields.steps.identity,
      DEFAULT_SIGNUP_FORM_VIEWS.provisioning.fields.steps.eval_account,
      DEFAULT_SIGNUP_FORM_VIEWS.provisioning.fields.steps.layouts,
      DEFAULT_SIGNUP_FORM_VIEWS.provisioning.fields.steps.site_locale,
      DEFAULT_SIGNUP_FORM_VIEWS.provisioning.fields.steps.invite,
    ]);
  });

  it("forgets a dead remembered status token and returns to the request screen", async () => {
    sessionStorage.setItem("noname_signup_status_token", "dead-token");
    sessionStorage.setItem("noname_signup_email", "owner@example.com");
    const calls = installFetch((call) => {
      if (call.method === "GET" && call.url.startsWith("/api/signup/status")) {
        return failure(404, "SIGNUP_INVALID_TOKEN", { error: "This signup could not be found." });
      }
      return undefined;
    });

    await renderForm();
    await wait(40);

    expect(calls.some((call) => call.url.includes("dead-token"))).toBe(true);
    expect(sessionStorage.getItem("noname_signup_status_token")).toBeNull();
    expect(container.textContent).toContain(DEFAULT_SIGNUP_FORM_VIEWS.request.title);
    expect(container.querySelector("#signup-default-locale")).not.toBeNull();
  });

  it("resumes a pending verification after a remount during the in-flight verify and starts polling", async () => {
    window.history.replaceState({}, "", "/signup?token=verify-remount-token");
    let finishVerify: (response: StubResponse) => void = () => undefined;
    let statusCalls = 0;
    const calls = installFetch((call) => {
      if (call.method === "POST" && call.url === "/api/signup/verify") {
        return new Promise<StubResponse>((resolve) => {
          finishVerify = resolve;
        });
      }
      if (call.method === "GET" && call.url.startsWith("/api/signup/status")) {
        statusCalls += 1;
        return ok({
          status: statusCalls === 1 ? "provisioning" : "ready",
          slug: "acme",
          steps: [
            { name: "directory", status: "done" },
            { name: "site_locale", status: statusCalls === 1 ? "pending" : "done" },
          ],
          loginUrl: "/login?redirect=%2Fadmin",
          failure: null,
        });
      }
      return undefined;
    });

    await renderForm();
    // Verify is in flight: the token was stripped from the address bar and persisted for resume.
    expect(calls.filter((call) => call.url === "/api/signup/verify")).toHaveLength(1);
    expect(window.location.search).toBe("");
    expect(sessionStorage.getItem("noname_signup_verification_token")).toBe("verify-remount-token");

    // Simulate the page loader/session settling and remounting the form mid-verify (new provider/store).
    act(() => root.unmount());
    container.remove();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await renderForm();
    // The remount resumed the persisted token — still one POST, not a second consumption attempt.
    expect(calls.filter((call) => call.url === "/api/signup/verify")).toHaveLength(1);

    await act(async () => {
      finishVerify(
        ok({
          status: "provisioning",
          slug: "acme",
          statusToken: "remount-status-token",
          loginUrl: "/login?redirect=%2Fadmin",
        }),
      );
      await flush();
    });

    // The verify outcome was handled by the remount: pending token cleared, status token remembered.
    await wait(5);
    expect(sessionStorage.getItem("noname_signup_verification_token")).toBeNull();
    expect(sessionStorage.getItem("noname_signup_status_token")).toBe("remount-status-token");
    expect(container.textContent).toContain(DEFAULT_SIGNUP_FORM_VIEWS.provisioning.title);

    // Polling starts from the remembered status token and reaches ready with the login URL.
    await wait(80);
    expect(
      calls.some((call) => call.method === "GET" && call.url.includes("remount-status-token")),
    ).toBe(true);
    expect(container.textContent).toContain(DEFAULT_SIGNUP_FORM_VIEWS.ready.title);
    expect(container.querySelector('a[href="/login?redirect=%2Fadmin"]')).not.toBeNull();
  });

  it("survives StrictMode's double mount without re-spending the one-shot verify token", async () => {
    window.history.replaceState({}, "", "/signup?token=verify-strict-token");
    const calls = installFetch((call) => {
      if (call.method === "POST" && call.url === "/api/signup/verify") {
        return ok({
          status: "ready",
          slug: "acme",
          statusToken: "strict-status-token",
          loginUrl: "/login?redirect=%2Fadmin",
        });
      }
      return undefined;
    });

    await renderForm(true);
    await wait(20);

    expect(calls.filter((call) => call.url === "/api/signup/verify")).toHaveLength(1);
    expect(sessionStorage.getItem("noname_signup_verification_token")).toBeNull();
    expect(sessionStorage.getItem("noname_signup_status_token")).toBe("strict-status-token");
    expect(container.textContent).toContain(DEFAULT_SIGNUP_FORM_VIEWS.ready.title);
    expect(container.querySelector('a[href="/login?redirect=%2Fadmin"]')).not.toBeNull();
  });
});
