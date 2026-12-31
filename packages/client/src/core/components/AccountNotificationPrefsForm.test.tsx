// @vitest-environment happy-dom
import { accountCommunicationPrefsSpec, adminAccountSpec } from "@noname/layout-defaults/specs";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ACCOUNT_NOTIFICATION_PREFS_STATE } from "../login-state";
import { AccountNotificationPrefsForm } from "./AccountNotificationPrefsForm";

const hoisted = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
  dispatches: [] as Array<{ action: string; params?: Record<string, unknown> }>,
}));

vi.mock("@json-render/react", () => ({
  useStateValue: (path: string) => hoisted.state[path],
  useActions: () => ({
    execute: async (binding: { action: string; params?: Record<string, unknown> }) => {
      hoisted.dispatches.push(binding);
    },
  }),
}));

vi.mock("../../auth/session", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../auth/session")>();
  return { ...actual, hasSessionHint: () => true };
});

function specPropsFrom(spec: unknown): Record<string, unknown> {
  const elements = (
    spec as {
      elements: Record<string, { type?: string; props?: Record<string, unknown> }>;
    }
  ).elements;
  const panel = Object.values(elements).find(
    (element) => element.type === "AccountNotificationPrefsForm",
  );
  if (!panel?.props) throw new Error("the preferences layout has no form props");
  return panel.props;
}

function specProps(): Record<string, unknown> {
  return specPropsFrom(accountCommunicationPrefsSpec);
}

const CHANNELS = { email: true, sms: false, push: true, in_app: true };
const CATEGORIES = { marketing: false, operational: true };

let container: HTMLDivElement;
let root: Root;

async function renderWith(
  loaded: Record<string, unknown>,
  props: Record<string, unknown> = specProps(),
): Promise<void> {
  hoisted.state = {
    [ACCOUNT_NOTIFICATION_PREFS_STATE.loaded]: loaded,
    [ACCOUNT_NOTIFICATION_PREFS_STATE.loading]: false,
    [ACCOUNT_NOTIFICATION_PREFS_STATE.error]: null,
  };
  await act(async () => {
    root.render(<AccountNotificationPrefsForm props={props as never} emit={() => {}} />);
  });
}

function checkbox(id: string): HTMLInputElement {
  const element = container.querySelector<HTMLInputElement>(`#${id}`);
  if (!element) throw new Error(`missing checkbox #${id}`);
  return element;
}

async function click(element: HTMLElement): Promise<void> {
  await act(async () => {
    element.click();
    await Promise.resolve();
  });
}

async function submit(): Promise<void> {
  const button = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (candidate) => candidate.type === "submit",
  );
  if (!button) throw new Error("the preferences form has no submit button");
  await click(button);
}

function savedParams(): Record<string, unknown> | undefined {
  return hoisted.dispatches.find((entry) => entry.action === "saveNotificationPreferences")?.params;
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  hoisted.state = {};
  hoisted.dispatches = [];
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("AccountNotificationPrefsForm agent review trigger", () => {
  it("shows the loaded trigger preference and defaults to on when absent", async () => {
    await renderWith({
      channels: CHANNELS,
      categories: CATEGORIES,
      triggers: { "agent-review-requested": { enabled: false } },
      timezone: "UTC",
    });
    expect(checkbox("pref-trigger-agent-review-requested").checked).toBe(false);

    act(() => root.unmount());
    root = createRoot(container);
    await renderWith({
      channels: CHANNELS,
      categories: CATEGORIES,
      timezone: "UTC",
    });
    expect(checkbox("pref-trigger-agent-review-requested").checked).toBe(true);
  });

  it("saves the toggled trigger and preserves the other trigger preferences", async () => {
    await renderWith({
      channels: CHANNELS,
      categories: CATEGORIES,
      triggers: {
        "agent-review-requested": { enabled: false },
        "another-trigger": { enabled: false },
      },
      timezone: "UTC",
    });
    await click(checkbox("pref-trigger-agent-review-requested"));
    await submit();

    expect(savedParams()).toEqual({
      channels: CHANNELS,
      categories: CATEGORIES,
      triggers: {
        "agent-review-requested": { enabled: true },
        "another-trigger": { enabled: false },
      },
      timezone: "UTC",
    });
  });

  it("still saves channel, category and timezone changes with the trigger map", async () => {
    await renderWith({
      channels: CHANNELS,
      categories: CATEGORIES,
      triggers: {
        "agent-review-requested": { enabled: true },
        "another-trigger": { enabled: false },
      },
      timezone: "UTC",
    });
    await click(checkbox("pref-channel-email"));
    await click(checkbox("pref-category-marketing"));
    const timezoneSelect = container.querySelector<HTMLSelectElement>("#pref-timezone");
    if (!timezoneSelect) throw new Error("the timezone select is missing");
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set;
      setter?.call(timezoneSelect, "Europe/Paris");
      timezoneSelect.dispatchEvent(new Event("change", { bubbles: true }));
      await Promise.resolve();
    });
    await submit();

    expect(savedParams()).toEqual({
      channels: { ...CHANNELS, email: false },
      categories: { ...CATEGORIES, marketing: true },
      triggers: {
        "agent-review-requested": { enabled: true },
        "another-trigger": { enabled: false },
      },
      timezone: "Europe/Paris",
    });
  });

  it("carries helper copy naming email and in-app review requests and how to disable them", async () => {
    await renderWith({ channels: CHANNELS, categories: CATEGORIES, timezone: "UTC" });
    const helper = checkbox("pref-trigger-agent-review-requested").parentElement?.textContent ?? "";
    expect(helper).toContain("Agent review notifications");
    expect(helper).toContain("Email and in-app");
    expect(helper).toContain("turn this off");
  });

  it("omits the inbox link when the surface configures no inbox destination and keeps the storefront link", async () => {
    await renderWith({ channels: CHANNELS, categories: CATEGORIES, timezone: "UTC" });
    expect(container.querySelector('a[href="/account/notifications"]')?.textContent).toContain(
      "View notification inbox",
    );

    act(() => root.unmount());
    root = createRoot(container);
    await renderWith(
      { channels: CHANNELS, categories: CATEGORIES, timezone: "UTC" },
      specPropsFrom(adminAccountSpec),
    );
    expect(container.querySelector('a[href="/account/notifications"]')).toBeNull();
    expect(container.textContent).not.toContain("View notification inbox");
  });
});
