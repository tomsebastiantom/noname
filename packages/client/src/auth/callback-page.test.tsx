// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The OIDC callback had the same telemetry-gates-auth defect as the page loader: after the code exchange it awaited
 * `initBrowserObservability()` (a host lookup plus the replay recorder's dynamic rrweb import) before navigating.
 * A pending telemetry init left the visitor on "Completing sign-in…". The callback must navigate as soon as the
 * exchange succeeds; the next document initialises observability and syncs its user.
 */
const hoisted = vi.hoisted(() => ({
  observabilityStarts: 0,
  completed: 0,
  redirectPath: "/admin/platform",
}));

vi.mock("./idp-login", () => ({
  completeOAuthCallback: async () => {
    hoisted.completed += 1;
    return hoisted.redirectPath;
  },
}));

vi.mock("../platform/browser-observability", () => ({
  initBrowserObservability: () => {
    hoisted.observabilityStarts += 1;
    return new Promise<void>(() => undefined);
  },
  syncObservabilityUserFromSession: () => undefined,
}));

import { AuthCallbackPage } from "./callback-page";

let container: HTMLDivElement;
let root: Root;

async function flush(): Promise<void> {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  hoisted.observabilityStarts = 0;
  hoisted.completed = 0;
  hoisted.redirectPath = "/admin/platform";
  window.history.replaceState({}, "", "/auth/callback?code=test-code");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  window.history.replaceState({}, "", "/");
});

describe("AuthCallbackPage", () => {
  it("navigates to the post-login path while browser observability is still initializing", async () => {
    await act(async () => {
      root.render(<AuthCallbackPage />);
      await flush();
    });

    expect(hoisted.completed).toBe(1);
    // On the parent the callback waited on the never-settling observability promise and never navigated. The
    // navigation is the next document's business; the callback does not initialise telemetry at all.
    expect(hoisted.observabilityStarts).toBe(0);
    expect(window.location.pathname).toBe("/admin/platform");
  });
});
