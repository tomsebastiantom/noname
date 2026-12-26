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
  adapters: [] as Array<{
    onConnectionChange:
      | ((connected: boolean, close?: { code: number; reason: string }) => void)
      | null;
    onPresenceMessage: ((raw: string) => void) | null;
  }>,
  adapter: null as {
    onConnectionChange:
      | ((connected: boolean, close?: { code: number; reason: string }) => void)
      | null;
    onPresenceMessage: ((raw: string) => void) | null;
  } | null,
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
    constructor() {
      hoisted.adapters.push(this as never);
      hoisted.adapter = this as never;
    }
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
  hoisted.adapters = [];
  hoisted.adapter = null;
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
    const removeNetworkAdapter = vi.fn();
    hoisted.getLayoutCollabRepo.mockReturnValue({
      networkSubsystem: {
        addNetworkAdapter: vi.fn(),
        removeNetworkAdapter,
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
    expect(removeNetworkAdapter).toHaveBeenCalledTimes(1);
    await act(async () => {
      vi.advanceTimersByTime(10_000);
    });
    await flush();
    expect(hoisted.mint).toHaveBeenCalledTimes(1);
  });

  it("tears down the adapter on a terminal WS 4403 close", async () => {
    hoisted.mint.mockResolvedValue({ ticket: "ticket", expiresIn: 60 });
    const removeNetworkAdapter = vi.fn();
    hoisted.getLayoutCollabRepo.mockReturnValue({
      networkSubsystem: {
        addNetworkAdapter: vi.fn(),
        removeNetworkAdapter,
      },
    });
    hoisted.awaitCollabDocHandle.mockReturnValue(new Promise(() => {}));

    await act(async () => {
      root.render(<Harness />);
    });
    await flush();
    expect(hoisted.adapter).not.toBeNull();

    await act(async () => {
      hoisted.adapter?.onConnectionChange?.(false, { code: 4403, reason: "forbidden" });
    });

    expect(latest.unavailable).toBe(true);
    expect(latest.error).toBeNull();
    expect(hoisted.adapter?.onConnectionChange).toBeNull();
    expect(removeNetworkAdapter).toHaveBeenCalledTimes(1);
  });

  it("treats WS 4000 (replaced/invalid peer) as terminal and does not reconnect", async () => {
    hoisted.mint.mockResolvedValue({ ticket: "ticket", expiresIn: 60 });
    const removeNetworkAdapter = vi.fn();
    hoisted.getLayoutCollabRepo.mockReturnValue({
      networkSubsystem: {
        addNetworkAdapter: vi.fn(),
        removeNetworkAdapter,
      },
    });
    hoisted.awaitCollabDocHandle.mockReturnValue(new Promise(() => {}));

    await act(async () => {
      root.render(<Harness />);
    });
    await flush();
    expect(hoisted.adapter).not.toBeNull();

    await act(async () => {
      hoisted.adapter?.onConnectionChange?.(false, { code: 4000, reason: "replaced" });
    });

    expect(latest.unavailable).toBe(true);
    expect(latest.error).toBeNull();
    expect(hoisted.adapter?.onConnectionChange).toBeNull();
    expect(removeNetworkAdapter).toHaveBeenCalledTimes(1);

    await act(async () => {
      vi.advanceTimersByTime(10_000);
    });
    await flush();
    expect(hoisted.mint).toHaveBeenCalledTimes(1);
  });

  it("ignores a stale adapter's 4000 after a reconnect replaced it", async () => {
    hoisted.mint.mockResolvedValue({ ticket: "ticket", expiresIn: 60 });
    const removeNetworkAdapter = vi.fn();
    hoisted.getLayoutCollabRepo.mockReturnValue({
      networkSubsystem: {
        addNetworkAdapter: vi.fn(),
        removeNetworkAdapter,
      },
    });
    hoisted.awaitCollabDocHandle.mockReturnValue(new Promise(() => {}));

    await act(async () => {
      root.render(<Harness />);
    });
    await flush();
    expect(hoisted.adapters).toHaveLength(1);
    const stale = hoisted.adapters[0]?.onConnectionChange;
    expect(stale).toBeTypeOf("function");

    await act(async () => {
      stale?.(false, { code: 1006, reason: "network" });
    });
    await act(async () => {
      vi.advanceTimersByTime(500);
    });
    await flush();

    expect(hoisted.mint).toHaveBeenCalledTimes(2);
    expect(hoisted.adapters).toHaveLength(2);
    expect(removeNetworkAdapter).toHaveBeenCalledTimes(1);

    await act(async () => {
      stale?.(false, { code: 4000, reason: "replaced" });
    });

    expect(latest.unavailable).toBe(false);
    expect(removeNetworkAdapter).toHaveBeenCalledTimes(1);
    expect(hoisted.adapters[1]?.onConnectionChange).not.toBeNull();
  });

  it("invalidates an in-flight connect attempt when a terminal 4000 arrives", async () => {
    hoisted.mint.mockResolvedValue({ ticket: "ticket", expiresIn: 60 });
    const removeNetworkAdapter = vi.fn();
    hoisted.getLayoutCollabRepo.mockReturnValue({
      networkSubsystem: {
        addNetworkAdapter: vi.fn(),
        removeNetworkAdapter,
      },
    });
    const lateHandle = {
      on: vi.fn(),
      off: vi.fn(),
      doc: () => SPEC,
    };
    let resolveHandle: ((handle: unknown) => void) | undefined;
    hoisted.awaitCollabDocHandle.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveHandle = resolve;
      }),
    );

    await act(async () => {
      root.render(<Harness />);
    });
    await flush();
    expect(hoisted.adapters).toHaveLength(1);

    await act(async () => {
      hoisted.adapters[0]?.onConnectionChange?.(false, { code: 4000, reason: "replaced" });
    });
    await flush();
    expect(latest.unavailable).toBe(true);

    resolveHandle?.(lateHandle);
    await flush();
    await act(async () => {
      vi.advanceTimersByTime(400);
    });
    await flush();

    expect(latest.unavailable).toBe(true);
    expect(latest.connected).toBe(false);
    expect(lateHandle.on).not.toHaveBeenCalled();
    expect(removeNetworkAdapter).toHaveBeenCalledTimes(1);
  });

  it("ignores an old connect attempt's late failure after the replacement adapter is live", async () => {
    hoisted.mint.mockResolvedValue({ ticket: "ticket", expiresIn: 60 });
    const removeNetworkAdapter = vi.fn();
    hoisted.getLayoutCollabRepo.mockReturnValue({
      networkSubsystem: {
        addNetworkAdapter: vi.fn(),
        removeNetworkAdapter,
      },
    });
    let rejectFirst: ((error: unknown) => void) | undefined;
    hoisted.awaitCollabDocHandle
      .mockReturnValueOnce(
        new Promise((_resolve, reject) => {
          rejectFirst = reject;
        }),
      )
      .mockReturnValueOnce(new Promise(() => {}));

    await act(async () => {
      root.render(<Harness />);
    });
    await flush();
    await act(async () => {
      hoisted.adapters[0]?.onConnectionChange?.(false, { code: 1006, reason: "network" });
    });
    await act(async () => {
      vi.advanceTimersByTime(500);
    });
    await flush();
    expect(hoisted.adapters).toHaveLength(2);

    rejectFirst?.(new Error("old attempt failed"));
    await flush();

    expect(latest.error).toBeNull();
    expect(latest.unavailable).toBe(false);
    expect(removeNetworkAdapter).toHaveBeenCalledTimes(1);
    expect(hoisted.adapters[1]?.onConnectionChange).not.toBeNull();
  });

  it("ignores an old connect attempt's late success after the replacement adapter is live", async () => {
    hoisted.mint.mockResolvedValue({ ticket: "ticket", expiresIn: 60 });
    const removeNetworkAdapter = vi.fn();
    hoisted.getLayoutCollabRepo.mockReturnValue({
      networkSubsystem: {
        addNetworkAdapter: vi.fn(),
        removeNetworkAdapter,
      },
    });
    const lateHandle = {
      on: vi.fn(),
      off: vi.fn(),
      doc: () => SPEC,
    };
    let resolveFirst: ((handle: unknown) => void) | undefined;
    hoisted.awaitCollabDocHandle
      .mockReturnValueOnce(
        new Promise((resolve) => {
          resolveFirst = resolve;
        }),
      )
      .mockReturnValueOnce(new Promise(() => {}));

    await act(async () => {
      root.render(<Harness />);
    });
    await flush();
    await act(async () => {
      hoisted.adapters[0]?.onConnectionChange?.(false, { code: 1006, reason: "network" });
    });
    await act(async () => {
      vi.advanceTimersByTime(500);
    });
    await flush();
    expect(hoisted.adapters).toHaveLength(2);

    resolveFirst?.(lateHandle);
    await flush();
    await act(async () => {
      vi.advanceTimersByTime(400);
    });
    await flush();

    expect(latest.connected).toBe(false);
    expect(lateHandle.on).not.toHaveBeenCalled();
    expect(removeNetworkAdapter).toHaveBeenCalledTimes(1);
  });
});
