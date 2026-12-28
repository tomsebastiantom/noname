// @vitest-environment happy-dom
import { adminIntegrationsSpec } from "@noname/layout-defaults/specs";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN_STATE } from "../../../core/admin-state";
import { IntegrationsCommsFormBody } from "./IntegrationsCommsForm";

/**
 * UX-INT-03: the provider card must let an operator verify a saved email provider with an
 * explicit recipient, show the truthful result, and never put the API key into the DOM.
 */
const hoisted = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
  bindings: [] as Array<{ action: string; params?: unknown }>,
}));

vi.mock("@json-render/react", () => ({
  useActions: () => ({
    execute: async (binding: { action: string; params?: unknown }) => {
      hoisted.bindings.push(binding);
    },
  }),
  useStateValue: (path: string) => hoisted.state[path],
}));

function commsProps(): Record<string, unknown> {
  const spec = adminIntegrationsSpec as {
    elements: Record<string, { type?: string; props?: Record<string, unknown> }>;
  };
  const panel = Object.values(spec.elements).find(
    (element) => element.type === "IntegrationsCommsForm",
  );
  if (!panel?.props) throw new Error("the admin_integrations panel has no comms form props");
  return panel.props;
}

function loaded(overrides: Record<string, unknown> = {}) {
  return {
    emailProvider: "resend",
    hasOrgKey: true,
    fromEmail: "noreply@example.com",
    loadedAt: 1,
    ...overrides,
  };
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  hoisted.state = {
    [ADMIN_STATE.integrations.comms.loaded]: loaded(),
    [ADMIN_STATE.integrations.comms.loading]: false,
    [ADMIN_STATE.integrations.comms.error]: null,
    [ADMIN_STATE.integrations.comms.testSending]: false,
    [ADMIN_STATE.integrations.comms.testResult]: null,
  };
  hoisted.bindings = [];
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function renderPanel(): Promise<void> {
  return act(async () => {
    root.render(<IntegrationsCommsFormBody props={commsProps() as never} emit={() => {}} />);
  });
}

function testInput(): HTMLInputElement {
  const input = container.querySelector<HTMLInputElement>("#comms-test-recipient");
  if (!input) throw new Error("the test recipient input is missing");
  return input;
}

function testForm(): HTMLFormElement {
  const form = testInput().closest("form");
  if (!form) throw new Error("the test email form is missing");
  return form;
}

async function setInput(input: HTMLInputElement, value: string): Promise<void> {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function submitTestForm(): Promise<void> {
  await act(async () => {
    testForm().dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
}

function sentBindings(): Array<{ action: string; params?: unknown }> {
  return hoisted.bindings.filter((binding) => binding.action === "sendCommsTestEmail");
}

describe("IntegrationsCommsForm test email (UX-INT-03)", () => {
  it("requires an explicit recipient and does not dispatch with an empty one", async () => {
    await renderPanel();
    await submitTestForm();

    expect(sentBindings()).toEqual([]);
    expect(testInput().value).toBe("");
    expect(container.textContent).toContain("Enter an email address to send the test to.");
  });

  it("dispatches the recipient only, never the typed API key", async () => {
    await renderPanel();
    const apiKey = container.querySelector<HTMLInputElement>("#comms-api-key");
    if (!apiKey) throw new Error("the API key input is missing");
    await setInput(apiKey, "re_live_secret_key");
    await setInput(testInput(), "owner@example.com");
    await submitTestForm();

    expect(sentBindings()).toEqual([
      { action: "sendCommsTestEmail", params: { recipient: "owner@example.com" } },
    ]);
    expect(container.textContent).not.toContain("re_live_secret_key");
  });

  it("shows the pending state while the test is in flight", async () => {
    hoisted.state[ADMIN_STATE.integrations.comms.testSending] = true;
    await renderPanel();

    const button = testForm().querySelector<HTMLButtonElement>('button[type="submit"]');
    expect(button?.textContent).toBe("Sending test email…");
    expect(button?.disabled).toBe(true);
  });

  it("renders a sent result truthfully", async () => {
    hoisted.state[ADMIN_STATE.integrations.comms.testResult] = {
      status: "sent",
      provider: "resend",
      messageId: "msg-1",
    };
    await renderPanel();

    expect(container.textContent).toContain("Test email sent — the provider accepted it.");
    expect(container.textContent).not.toContain("Test email failed");
  });

  it("renders a queued result truthfully", async () => {
    hoisted.state[ADMIN_STATE.integrations.comms.testResult] = { status: "queued" };
    await renderPanel();

    expect(container.textContent).toContain("Test email queued for delivery.");
    expect(container.textContent).not.toContain("Test email sent —");
  });

  it("renders a provider failure with its safe message", async () => {
    hoisted.state[ADMIN_STATE.integrations.comms.testResult] = {
      status: "failed",
      provider: "resend",
      error: "Resend send failed (401): invalid key",
    };
    await renderPanel();

    expect(container.textContent).toContain("Test email failed: Resend send failed (401)");
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("Test email failed");
  });

  it("shows no last-verified claim before a test has succeeded", async () => {
    await renderPanel();

    expect(container.textContent).toContain(
      "Not verified yet — send a test email to verify the saved provider.",
    );
    expect(container.textContent).not.toContain("Last verified");
  });

  it("shows the persisted last verified time and result after a successful test", async () => {
    hoisted.state[ADMIN_STATE.integrations.comms.loaded] = loaded({
      lastVerifiedAt: "2026-12-27T12:00:00.000Z",
      lastVerifiedResult: "sent",
    });
    await renderPanel();

    expect(container.textContent).toContain("Last verified ");
    expect(container.textContent).toContain("Sent");
    expect(container.textContent).not.toContain("Not verified yet");
  });
});
