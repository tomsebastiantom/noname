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
  holdSave: false,
  saveResolvers: [] as Array<() => void>,
}));

vi.mock("@json-render/react", () => ({
  useActions: () => ({
    execute: async (binding: { action: string; params?: unknown }) => {
      hoisted.bindings.push(binding);
      if (hoisted.holdSave && binding.action === "saveIntegrationsComms") {
        await new Promise<void>((resolve) => hoisted.saveResolvers.push(resolve));
      }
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
  hoisted.holdSave = false;
  hoisted.saveResolvers = [];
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

function saveForm(): HTMLFormElement {
  const form = container.querySelector<HTMLFormElement>("form");
  if (!form) throw new Error("the comms settings form is missing");
  return form;
}

function saveButton(): HTMLButtonElement | null {
  return saveForm().querySelector<HTMLButtonElement>('button[type="submit"]');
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

async function submitSaveForm(): Promise<void> {
  await act(async () => {
    saveForm().dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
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

  it("dispatches recipient plus the localized flat subject/body, never the typed API key", async () => {
    await renderPanel();
    const props = commsProps();
    const apiKey = container.querySelector<HTMLInputElement>("#comms-api-key");
    if (!apiKey) throw new Error("the API key input is missing");
    await setInput(apiKey, "re_live_secret_key");
    await setInput(testInput(), "owner@example.com");
    await submitTestForm();

    expect(sentBindings()).toEqual([
      {
        action: "sendCommsTestEmail",
        params: {
          recipient: "owner@example.com",
          subject: props.testEmailSubject,
          body: props.testEmailBody,
        },
      },
    ]);
    expect(container.textContent).not.toContain("re_live_secret_key");
  });

  it("shows the pending state while the test is in flight", async () => {
    hoisted.state[ADMIN_STATE.integrations.comms.testSending] = true;
    await renderPanel();

    const button = testForm().querySelector<HTMLButtonElement>('button[type="submit"]');
    expect(button?.textContent).toBe("Sending test email…");
    expect(button?.disabled).toBe(true);
    expect(saveButton()?.disabled).toBe(true);
    await submitSaveForm();
    expect(
      hoisted.bindings.filter((binding) => binding.action === "saveIntegrationsComms"),
    ).toEqual([]);
  });

  it("blocks a test send and disables its button while a save is pending", async () => {
    hoisted.holdSave = true;
    await renderPanel();
    await setInput(testInput(), "owner@example.com");
    await act(async () => {
      saveForm().dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });

    expect(hoisted.bindings.some((binding) => binding.action === "saveIntegrationsComms")).toBe(
      true,
    );
    const testButton = testForm().querySelector<HTMLButtonElement>('button[type="submit"]');
    expect(testButton?.disabled).toBe(true);
    await submitTestForm();
    expect(sentBindings()).toEqual([]);

    await act(async () => {
      for (const resolve of hoisted.saveResolvers) resolve();
      await Promise.resolve();
    });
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

  it("renders deterministic failure codes as flat copy, not raw server prose", async () => {
    hoisted.state[ADMIN_STATE.integrations.comms.testResult] = {
      status: "failed",
      reason: "no_credentials",
    };
    await renderPanel();

    expect(container.textContent).toContain(
      "No email credentials are saved. Save a provider and API key first.",
    );
    expect(container.textContent).not.toContain("Test email failed");
  });

  it("renders a rejected test request as failed without blaming the provider", async () => {
    hoisted.state[ADMIN_STATE.integrations.comms.testResult] = {
      status: "failed",
      reason: "request_rejected",
    };
    await renderPanel();

    expect(container.textContent).toContain(
      "The test request was rejected before the provider was called. Check your access and the recipient address.",
    );
    expect(container.textContent).not.toContain("Test email failed");
    expect(container.textContent).not.toContain("could not confirm");
  });

  it("renders a missing sender secret with its own flat copy", async () => {
    hoisted.state[ADMIN_STATE.integrations.comms.testResult] = {
      status: "failed",
      reason: "sender_secret_missing",
    };
    await renderPanel();

    expect(container.textContent).toContain(
      "The saved provider credentials are incomplete: this provider requires a secret key.",
    );
    expect(container.textContent).not.toContain("Test email failed");
  });

  it("renders a provider no-response outcome as unconfirmed, not failed", async () => {
    hoisted.state[ADMIN_STATE.integrations.comms.testResult] = {
      status: "unconfirmed",
      provider: "resend",
      reason: "provider_no_response",
    };
    await renderPanel();

    expect(container.textContent).toContain(
      "The email provider did not confirm the test message. Check the provider dashboard or the recipient's inbox before retrying.",
    );
    expect(container.textContent).not.toContain("Test email failed");
  });

  it("renders an unconfirmed transport outcome without claiming the send failed", async () => {
    hoisted.state[ADMIN_STATE.integrations.comms.testResult] = {
      status: "unconfirmed",
      reason: "transport",
    };
    await renderPanel();

    expect(container.textContent).toContain(
      "We could not confirm whether the test email was sent. Check the provider dashboard or the recipient's inbox before retrying.",
    );
    expect(container.textContent).not.toContain("Test email failed");
  });

  it("separates a sent-but-unrecorded verification from a provider failure", async () => {
    hoisted.state[ADMIN_STATE.integrations.comms.testResult] = {
      status: "unconfirmed",
      provider: "resend",
      messageId: "msg-1",
      reason: "verification_not_saved",
    };
    await renderPanel();

    expect(container.textContent).toContain(
      "The provider accepted the test email, but the verification could not be recorded; last verified was not updated.",
    );
    expect(container.textContent).not.toContain("Test email failed");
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
      verificationState: "verified",
      lastVerifiedAt: "2026-12-27T12:00:00.000Z",
      lastVerifiedResult: "sent",
    });
    await renderPanel();

    expect(container.textContent).toContain("Last verified ");
    expect(container.textContent).toContain("Sent");
    expect(container.textContent).not.toContain("Not verified yet");
  });

  it("hides last verified and asks for a retest when credentials changed since verification", async () => {
    hoisted.state[ADMIN_STATE.integrations.comms.loaded] = loaded({
      verificationState: "stale",
      lastVerifiedAt: "2026-12-27T12:00:00.000Z",
      lastVerifiedResult: "sent",
    });
    await renderPanel();

    expect(container.textContent).toContain(
      "Credentials changed since last verification — retest.",
    );
    expect(container.textContent).not.toContain("Last verified ");
    expect(container.textContent).not.toContain("Not verified yet");
  });
});
