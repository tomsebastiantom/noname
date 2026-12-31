// @vitest-environment happy-dom
import { adminContentSpec } from "@noname/layout-defaults/specs";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ContentEntryAdmin } from "./ContentEntryAdmin";
import type { ContentEntryAdminLabels } from "./content-entry-types";

const hoisted = vi.hoisted(() => ({
  readSessionSnapshot: vi.fn(),
  listProps: null as Record<string, unknown> | null,
  editorProps: null as Record<string, unknown> | null,
}));

vi.mock("../../../auth/session-snapshot", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../auth/session-snapshot")>();
  return { ...actual, readSessionSnapshot: hoisted.readSessionSnapshot };
});

vi.mock("../../../documents/content-entries", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../documents/content-entries")>();
  return { ...actual, listContentTypes: vi.fn(async () => []) };
});

vi.mock("./content-entry-list", () => ({
  ContentEntryList: (props: Record<string, unknown>) => {
    hoisted.listProps = props;
    return <div data-testid="content-list" />;
  },
}));

vi.mock("./content-entry-editor", () => ({
  ContentEntryEditor: (props: Record<string, unknown>) => {
    hoisted.editorProps = props;
    return <div data-testid="content-editor" />;
  },
}));

const LABELS = (() => {
  const spec = adminContentSpec as
    { elements?: Record<string, { type?: unknown; props?: Record<string, unknown> }> } | undefined;
  const panel = Object.values(spec?.elements ?? {}).find(
    (element) => element.type === "ContentEntryAdmin",
  );
  return (panel?.props ?? {}) as unknown as ContentEntryAdminLabels & { locale: string };
})();

const SESSION = {
  userId: "user-1",
  permissions: ["content:draft_write", "content:publish", "scope:manage"],
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  document.cookie = "__Host-nn_csrf=lane-l98-token-csrf; Path=/; Secure";
  hoisted.readSessionSnapshot.mockReset();
  hoisted.listProps = null;
  hoisted.editorProps = null;
  window.history.replaceState({}, "", "/admin/content?entry=page:e1");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  sessionStorage.clear();
  document.cookie = "__Host-nn_csrf=; Path=/; Secure; Max-Age=0";
  window.history.replaceState({}, "", "/");
});

async function flush() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe("ContentEntryAdmin session authority", () => {
  it("uses the route session read for publish/share/folder and clears all three after retry", async () => {
    hoisted.readSessionSnapshot.mockRejectedValueOnce(new Error("HTTP 503"));
    await act(async () => {
      root.render(<ContentEntryAdmin props={LABELS} emit={() => {}} />);
    });
    await flush();

    expect(hoisted.editorProps?.canPublish).toBe(false);
    expect(hoisted.editorProps?.canManageAccess).toBe(false);
    expect(hoisted.editorProps?.folderAccess).toBe("unavailable");

    hoisted.readSessionSnapshot.mockResolvedValue(SESSION);
    const retry = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Retry",
    );
    expect(retry).toBeDefined();
    await act(async () => {
      retry?.click();
    });
    await flush();

    expect(hoisted.editorProps?.canPublish).toBe(true);
    expect(hoisted.editorProps?.canManageAccess).toBe(true);
    expect(hoisted.editorProps?.folderAccess).toBe("allowed");
    expect(hoisted.listProps?.folderAccess).toBe("allowed");
    expect(hoisted.readSessionSnapshot).toHaveBeenCalledWith(
      expect.objectContaining({ fresh: true }),
    );
  });
});
