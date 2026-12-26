// @vitest-environment happy-dom
import { visualEditorShellLabels } from "@noname/layout-defaults";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => ({
  loadPreviewSession: vi.fn(),
  loadLocaleOptions: vi.fn(),
  loadAudienceKeys: vi.fn(),
  loadOpenSnapshots: vi.fn(),
}));

vi.mock("./preview-api", () => ({
  createReviewShare: vi.fn(),
  exitPreview: vi.fn(),
  loadAudienceKeys: hoisted.loadAudienceKeys,
  loadLocaleOptions: hoisted.loadLocaleOptions,
  loadOpenSnapshots: hoisted.loadOpenSnapshots,
  loadPreviewSession: hoisted.loadPreviewSession,
  loadReviewShareStatus: vi.fn(),
  revokeReviewShare: vi.fn(),
  savePreviewAxes: vi.fn(),
}));

import { type PreviewPermissions, usePreviewContext } from "./use-preview-context";

let latest: ReturnType<typeof usePreviewContext>;

function Harness({ permissions }: { permissions: PreviewPermissions }) {
  latest = usePreviewContext(visualEditorShellLabels, permissions);
  return null;
}

let container: HTMLDivElement;
let root: Root;

async function flush() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  hoisted.loadPreviewSession.mockReset();
  hoisted.loadLocaleOptions.mockReset();
  hoisted.loadAudienceKeys.mockReset();
  hoisted.loadOpenSnapshots.mockReset();
  hoisted.loadPreviewSession.mockResolvedValue({ active: false });
  hoisted.loadLocaleOptions.mockResolvedValue({ locales: ["en-US"], defaultLocale: "en-US" });
  hoisted.loadAudienceKeys.mockResolvedValue(["recent_buyer"]);
  hoisted.loadOpenSnapshots.mockResolvedValue([]);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

async function render(permissions: PreviewPermissions) {
  await act(async () => {
    root.render(<Harness permissions={permissions} />);
  });
  await flush();
}

describe("preview context permission gates", () => {
  it("makes no audience or snapshot request without their permissions", async () => {
    await render({ canPreviewAudiences: false, canListSnapshots: false });

    expect(hoisted.loadAudienceKeys).not.toHaveBeenCalled();
    expect(hoisted.loadOpenSnapshots).not.toHaveBeenCalled();
    expect(latest.audienceLocked).toBe(true);
    expect(latest.snapshotsLocked).toBe(true);
  });

  it("stays locked for each missing permission even when the other is granted", async () => {
    await render({ canPreviewAudiences: false, canListSnapshots: true });

    expect(hoisted.loadAudienceKeys).not.toHaveBeenCalled();
    expect(hoisted.loadOpenSnapshots).toHaveBeenCalledTimes(1);
    expect(latest.audienceLocked).toBe(true);
    expect(latest.snapshotsLocked).toBe(false);
  });

  it("loads both when the session holds both permissions", async () => {
    await render({ canPreviewAudiences: true, canListSnapshots: true });

    expect(hoisted.loadAudienceKeys).toHaveBeenCalledTimes(1);
    expect(hoisted.loadOpenSnapshots).toHaveBeenCalledTimes(1);
    expect(latest.audienceLocked).toBe(false);
    expect(latest.snapshotsLocked).toBe(false);
  });

  it("clears a permission lock when the session later grants it", async () => {
    await render({ canPreviewAudiences: false, canListSnapshots: false });
    expect(latest.audienceLocked).toBe(true);
    expect(latest.snapshotsLocked).toBe(true);
    expect(hoisted.loadAudienceKeys).not.toHaveBeenCalled();

    await render({ canPreviewAudiences: true, canListSnapshots: true });

    expect(hoisted.loadAudienceKeys).toHaveBeenCalledTimes(1);
    expect(hoisted.loadOpenSnapshots).toHaveBeenCalledTimes(1);
    expect(latest.audienceLocked).toBe(false);
    expect(latest.snapshotsLocked).toBe(false);
  });

  it("does not let a superseded load overwrite the current permission state", async () => {
    let resolveAudience: ((keys: string[]) => void) | undefined;
    hoisted.loadAudienceKeys.mockReturnValueOnce(
      new Promise<string[]>((resolve) => {
        resolveAudience = resolve;
      }),
    );
    await render({ canPreviewAudiences: true, canListSnapshots: false });

    await render({
      canPreviewAudiences: false,
      canListSnapshots: false,
      sessionAvailable: false,
    });
    await flush();
    resolveAudience?.(["stale_audience"]);
    await flush();

    expect(latest.audienceKeys).toEqual([]);
    expect(latest.audienceLocked).toBe(true);
  });

  it("does not request preview axes while the session is unavailable", async () => {
    await render({
      canPreviewAudiences: true,
      canListSnapshots: true,
      sessionAvailable: false,
    });

    expect(hoisted.loadAudienceKeys).not.toHaveBeenCalled();
    expect(hoisted.loadOpenSnapshots).not.toHaveBeenCalled();
    expect(latest.audienceLocked).toBe(true);
    expect(latest.snapshotsLocked).toBe(true);
  });
});
