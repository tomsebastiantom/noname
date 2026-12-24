// @vitest-environment happy-dom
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
        manifest: { permissions: ["releases:platform_write"] },
        error: null,
      }) as never,
  };
});

import { ADMIN_STATE } from "../../../core/admin-state";
import { handlers } from "../../../platform/handlers";
import { PlatformTenantsAdmin, type PlatformTenantsAdminProps } from "./PlatformTenantsAdmin";

const platformPanel = Object.values(adminPlatformSpec.elements ?? {}).find(
  (element) => element.type === "PlatformTenantsAdmin",
);
const { languagesLabel: _languagesLabel, ...LABELS } = (platformPanel?.props ??
  {}) as PlatformTenantsAdminProps;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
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
    const store = createStateStore({});
    store.set(ADMIN_STATE.platform.tenants, [
      { orgId: "org-1", slug: "yogastore", status: "active", plan: null },
    ]);
    store.set(ADMIN_STATE.platform.rows, {
      "org-1": { provisioning: "ready", verdict: "missing", purge: { kind: "none" } },
    });
    store.set(ADMIN_STATE.platform.loading, false);
    const actionHandlers = handlers(
      () => store.set.bind(store) as unknown as SetState,
      () => store.getSnapshot(),
    );

    await act(async () => {
      root.render(
        <JSONUIProvider registry={{} as ComponentRegistry} store={store} handlers={actionHandlers}>
          <PlatformTenantsAdmin props={LABELS} emit={() => undefined} />
        </JSONUIProvider>,
      );
      await Promise.resolve();
    });

    const button = [...container.querySelectorAll("button")].find(
      (candidate) => candidate.textContent === "Languages",
    );
    expect(button).toBeDefined();
    expect(button?.getAttribute("aria-expanded")).toBe("false");
    expect(container.textContent).toContain("yogastore");
  });
});
