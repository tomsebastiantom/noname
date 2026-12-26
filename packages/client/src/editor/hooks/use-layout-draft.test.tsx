// @vitest-environment happy-dom
import type { Spec } from "@json-render/core";
import { visualEditorShellLabels } from "@noname/layout-defaults";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => ({
  fetchSession: vi.fn(),
  getLayoutForTemplate: vi.fn(),
  saveLayout: vi.fn(),
  publishLayout: vi.fn(),
}));

vi.mock("../../auth/session-snapshot", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../auth/session-snapshot")>();
  return { ...actual, readSessionSnapshot: hoisted.fetchSession };
});
vi.mock("../layout-entries", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../layout-entries")>();
  return {
    ...actual,
    getLayoutForTemplate: hoisted.getLayoutForTemplate,
    saveLayout: hoisted.saveLayout,
    publishLayout: hoisted.publishLayout,
  };
});

import { useLayoutDraft } from "./use-layout-draft";

const DISPLAY_SPEC: Spec = {
  root: "main",
  elements: { main: { type: "StackBase", props: {}, children: [] } },
};
const SAVED_SPEC = {
  root: "main",
  elements: { main: { type: "StackBase", props: { gap: 8 }, children: [] } },
};
let latest: ReturnType<typeof useLayoutDraft>;

function Harness() {
  latest = useLayoutDraft("home", DISPLAY_SPEC, "default", visualEditorShellLabels);
  return null;
}

let container: HTMLDivElement;
let root: Root;

async function flush() {
  await act(async () => {
    for (let index = 0; index < 6; index += 1) {
      await Promise.resolve();
    }
  });
}

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  hoisted.fetchSession.mockReset();
  hoisted.getLayoutForTemplate.mockReset();
  hoisted.saveLayout.mockReset();
  hoisted.publishLayout.mockReset();
  hoisted.fetchSession.mockResolvedValue({
    permissions: ["layout:draft_write", "layout:publish"],
  });
  hoisted.getLayoutForTemplate.mockResolvedValue({
    id: "layout-1",
    key: "home",
    segment: "default",
    status: "published",
    version: 1,
    updatedAt: "2026-12-26T02:00:06.000Z",
    data: { spec: DISPLAY_SPEC, contentRef: null },
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

async function renderLoaded() {
  await act(async () => {
    root.render(<Harness />);
  });
  await flush();
}

describe("useLayoutDraft server-sourced status", () => {
  it("keeps the saved DTO status and updatedAt instead of synthesising draft", async () => {
    await renderLoaded();
    expect(latest.draft?.status).toBe("published");

    hoisted.saveLayout.mockResolvedValue({
      id: "layout-1",
      key: "home",
      segment: "default",
      status: "published",
      version: 2,
      updatedAt: "2026-12-26T03:00:00.000Z",
      data: { spec: SAVED_SPEC, contentRef: null },
    });

    await act(async () => {
      await latest.saveDraft(SAVED_SPEC as unknown as Spec);
    });

    expect(latest.draft?.status).toBe("published");
    expect(latest.draft?.updatedAt).toBe("2026-12-26T03:00:00.000Z");
    expect(latest.dirty).toBe(false);
  });

  it("takes the published status from the publish response", async () => {
    await renderLoaded();
    hoisted.saveLayout.mockResolvedValue({
      id: "layout-1",
      key: "home",
      segment: "default",
      status: "published",
      version: 2,
      updatedAt: "2026-12-26T03:00:00.000Z",
      data: { spec: SAVED_SPEC, contentRef: null },
    });
    hoisted.publishLayout.mockResolvedValue({
      id: "layout-1",
      key: "home",
      segment: "default",
      status: "published",
      version: 2,
      updatedAt: "2026-12-26T04:00:00.000Z",
      data: { spec: SAVED_SPEC, contentRef: null },
    });

    await act(async () => {
      await latest.publishDraft(SAVED_SPEC as unknown as Spec);
    });

    expect(latest.draft?.status).toBe("published");
    expect(latest.draft?.updatedAt).toBe("2026-12-26T04:00:00.000Z");
  });

  it("maps one session read to the editor permission flags", async () => {
    hoisted.fetchSession.mockResolvedValue({
      permissions: ["layout:draft_write", "layout:publish", "tenant:manage", "content:publish"],
    });
    await renderLoaded();

    expect(hoisted.fetchSession).toHaveBeenCalledTimes(1);
    expect(latest.canPublish).toBe(true);
    expect(latest.canEditLayout).toBe(true);
    expect(latest.canPreviewAudiences).toBe(true);
    expect(latest.canListSnapshots).toBe(true);
    expect(latest.sessionUnavailable).toBe(false);
    expect(latest.sessionLoading).toBe(false);
  });

  it("keeps a failed session read unknown and retries it without reloading the layout", async () => {
    hoisted.fetchSession.mockRejectedValue(new Error("HTTP 503"));
    await renderLoaded();

    expect(latest.sessionUnavailable).toBe(true);
    expect(latest.sessionLoading).toBe(false);
    expect(latest.canEditLayout).toBe(false);
    expect(latest.canPublish).toBe(false);
    expect(hoisted.getLayoutForTemplate).toHaveBeenCalledTimes(1);

    hoisted.fetchSession.mockResolvedValue({
      permissions: ["layout:draft_write", "layout:publish"],
    });
    await act(async () => {
      latest.retrySession();
    });
    await flush();

    expect(latest.sessionUnavailable).toBe(false);
    expect(latest.canEditLayout).toBe(true);
    expect(latest.canPublish).toBe(true);
    expect(hoisted.getLayoutForTemplate).toHaveBeenCalledTimes(1);
    expect(hoisted.fetchSession).toHaveBeenLastCalledWith({ fresh: true });
  });
});
