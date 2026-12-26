// @vitest-environment happy-dom
import type { Spec } from "@json-render/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiFailureError } from "../../lib/api";

const hoisted = vi.hoisted(() => ({
  mint: vi.fn(),
  getLayoutCollabRepo: vi.fn(),
}));

vi.mock("./collab-api", () => ({
  layoutCollabWsUrl: (ticket: string) => `ws://test/${ticket}`,
  mintLayoutCollabTicket: hoisted.mint,
}));
vi.mock("./layout-collab-repo", () => ({ getLayoutCollabRepo: hoisted.getLayoutCollabRepo }));
vi.mock("./layout-collab-ws-adapter", () => ({ LayoutCollabWsAdapter: vi.fn() }));
vi.mock("./await-collab-doc-handle", () => ({ awaitCollabDocHandle: vi.fn() }));

import { useLayoutCollab } from "./use-layout-collab";

const SPEC: Spec = { root: "main", elements: {} };
let latest: ReturnType<typeof useLayoutCollab>;

function Harness() {
  latest = useLayoutCollab({
    enabled: true,
    layoutDocumentId: "layout-1",
    initialSpec: SPEC,
    onRemoteSpec: () => {},
  });
  return null;
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  hoisted.mint.mockReset();
  hoisted.getLayoutCollabRepo.mockReset();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

async function flush(): Promise<void> {
  await act(async () => {
    for (let index = 0; index < 6; index += 1) {
      await Promise.resolve();
    }
  });
}

describe("layout collab ticket failures", () => {
  it("classifies a 403 as unavailable and never schedules a reconnect", async () => {
    hoisted.mint.mockRejectedValue(new ApiFailureError("Forbidden", "FORBIDDEN", 403));

    await act(async () => {
      root.render(<Harness />);
    });
    await flush();

    expect(hoisted.mint).toHaveBeenCalledTimes(1);
    expect(latest.unavailable).toBe(true);
    expect(latest.error).toBeNull();

    await act(async () => {
      vi.advanceTimersByTime(10_000);
    });
    await flush();
    expect(hoisted.mint).toHaveBeenCalledTimes(1);
  });
});
