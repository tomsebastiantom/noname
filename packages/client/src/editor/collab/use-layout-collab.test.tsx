// @vitest-environment happy-dom
import type { Spec } from "@json-render/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiFailureError } from "../../lib/api";

const hoisted = vi.hoisted(() => ({
  mint: vi.fn(),
  getLayoutCollabRepo: vi.fn(),
  awaitCollabDocHandle: vi.fn(),
}));

vi.mock("./collab-api", () => ({
  layoutCollabWsUrl: (ticket: string) => `ws://test/${ticket}`,
  mintLayoutCollabTicket: hoisted.mint,
}));
vi.mock("./layout-collab-repo", () => ({ getLayoutCollabRepo: hoisted.getLayoutCollabRepo }));
vi.mock("./layout-collab-ws-adapter", () => ({
  LayoutCollabWsAdapter: class {
    onConnectionChange = null;
    onPresenceMessage = null;
    whenReady = async () => {};
    sendPresence = () => {};
  },
}));
vi.mock("./await-collab-doc-handle", () => ({
  awaitCollabDocHandle: hoisted.awaitCollabDocHandle,
}));

import { CollabDocumentUnavailableError } from "./collab-errors";
import { useLayoutCollab } from "./use-layout-collab";

const SPEC: Spec = { root: "main", elements: {} };
const LAYOUT_ID = "4e2481c4-c039-4a4a-9c0f-7628941a5835";
let latest: ReturnType<typeof useLayoutCollab>;

function Harness() {
  latest = useLayoutCollab({
    enabled: true,
    layoutDocumentId: LAYOUT_ID,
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
  hoisted.awaitCollabDocHandle.mockReset();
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
    for (let index = 0; index < 24; index += 1) {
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

  it("classifies an unavailable handle as unavailable without retrying or exposing doc()", async () => {
    hoisted.mint.mockResolvedValue({ ticket: "ticket", expiresIn: 60 });
    hoisted.getLayoutCollabRepo.mockReturnValue({
      networkSubsystem: {
        addNetworkAdapter: vi.fn(),
        removeNetworkAdapter: vi.fn(),
      },
    });
    hoisted.awaitCollabDocHandle.mockRejectedValue(new CollabDocumentUnavailableError());

    await act(async () => {
      root.render(<Harness />);
    });
    await flush();

    expect(hoisted.awaitCollabDocHandle).toHaveBeenCalledTimes(1);
    expect(latest.unavailable).toBe(true);
    expect(latest.error).toBeNull();
    await act(async () => {
      vi.advanceTimersByTime(10_000);
    });
    await flush();
    expect(hoisted.mint).toHaveBeenCalledTimes(1);
  });
});
