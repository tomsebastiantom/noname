// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAdminShellNotifications } from "./useAdminShellNotifications";

const mocks = vi.hoisted(() => ({
  loadInbox: vi.fn(),
  loadUnread: vi.fn(),
  markRead: vi.fn(),
  markAll: vi.fn(),
}));

vi.mock("../../auth/notifications-settings", () => ({
  loadCommsInbox: mocks.loadInbox,
  loadCommsInboxUnreadCount: mocks.loadUnread,
  markCommsInboxRead: mocks.markRead,
  markAllCommsInboxRead: mocks.markAll,
}));
vi.mock("../../auth/session", () => ({
  hasSessionHint: () => true,
  recordSessionIdentity: () => undefined,
  notifyLogin: () => undefined,
}));
vi.mock("./useCommsInboxStream", () => ({ useCommsInboxStream: vi.fn() }));

function item(id: string, title: string, readAt: string | null) {
  return {
    id,
    orgId: "org-1",
    userId: "user-1",
    title,
    body: "Body",
    trigger: null,
    metadata: {},
    readAt,
    createdAt: "2026-12-26T16:00:00.000Z",
  };
}

function Harness() {
  const notifications = useAdminShellNotifications();
  return (
    <div>
      <output data-unread={notifications.unread}>{notifications.unread}</output>
      <span data-load-error={notifications.loadError ? "yes" : "no"} />
      <span data-write-error={notifications.writeError ? "yes" : "no"} />
      <span data-first-read={notifications.items[0]?.readAt ?? "none"} />
      <button type="button" onClick={() => notifications.markRead("one")}>
        read
      </button>
      <button type="button" onClick={() => notifications.markAllRead()}>
        all
      </button>
      <button type="button" onClick={() => notifications.retryWrite()}>
        retry
      </button>
    </div>
  );
}

let container: HTMLDivElement;
let root: Root;

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("useAdminShellNotifications", () => {
  it("loads the unread count and recent items from the existing inbox endpoints", async () => {
    mocks.loadUnread.mockResolvedValue(2);
    mocks.loadInbox.mockResolvedValue({ items: [item("one", "One", null)], nextCursor: null });
    act(() => root.render(<Harness />));
    await settle();
    expect(mocks.loadUnread).toHaveBeenCalledTimes(1);
    expect(mocks.loadInbox).toHaveBeenCalledWith({ limit: 5 });
    expect(container.querySelector("output")?.getAttribute("data-unread")).toBe("2");
    expect(container.querySelector("[data-first-read]")?.getAttribute("data-first-read")).toBe(
      "none",
    );
  });

  it("marks a row read only after the server confirms it", async () => {
    mocks.loadUnread.mockResolvedValueOnce(1).mockResolvedValue(0);
    mocks.loadInbox
      .mockResolvedValueOnce({ items: [item("one", "One", null)], nextCursor: null })
      .mockResolvedValue({
        items: [item("one", "One", "2026-12-26T16:01:00.000Z")],
        nextCursor: null,
      });
    mocks.markRead.mockResolvedValueOnce(item("one", "One", "2026-12-26T16:01:00.000Z"));
    act(() => root.render(<Harness />));
    await settle();
    const read = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "read",
    );
    act(() => read?.click());
    await settle();
    expect(mocks.markRead).toHaveBeenCalledWith("one");
    expect(container.querySelector("output")?.getAttribute("data-unread")).toBe("0");
    expect(container.querySelector("[data-first-read]")?.getAttribute("data-first-read")).toBe(
      "2026-12-26T16:01:00.000Z",
    );
  });

  it("does not claim a failed read or failed mark-all succeeded", async () => {
    mocks.loadUnread.mockResolvedValue(1);
    mocks.loadInbox.mockResolvedValue({ items: [item("one", "One", null)], nextCursor: null });
    mocks.markRead.mockRejectedValueOnce(new Error("denied"));
    act(() => root.render(<Harness />));
    await settle();
    const read = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "read",
    );
    act(() => read?.click());
    await settle();
    expect(container.querySelector("output")?.getAttribute("data-unread")).toBe("1");
    expect(container.querySelector("[data-write-error]")?.getAttribute("data-write-error")).toBe(
      "yes",
    );
    expect(container.querySelector("[data-load-error]")?.getAttribute("data-load-error")).toBe(
      "no",
    );
    expect(container.querySelector("[data-first-read]")?.getAttribute("data-first-read")).toBe(
      "none",
    );

    mocks.markAll.mockRejectedValueOnce(new Error("denied"));
    const all = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "all",
    );
    act(() => all?.click());
    await settle();
    expect(container.querySelector("output")?.getAttribute("data-unread")).toBe("1");
    expect(mocks.markAll).toHaveBeenCalledTimes(1);
  });

  it("ignores a second read activation while the first write is still pending", async () => {
    mocks.loadUnread.mockResolvedValueOnce(1).mockResolvedValue(0);
    mocks.loadInbox
      .mockResolvedValueOnce({ items: [item("one", "One", null)], nextCursor: null })
      .mockResolvedValue({
        items: [item("one", "One", "2026-12-26T16:01:00.000Z")],
        nextCursor: null,
      });
    let resolveRead: (value: ReturnType<typeof item>) => void = () => undefined;
    const pending = new Promise<ReturnType<typeof item>>((resolve) => {
      resolveRead = resolve;
    });
    mocks.markRead.mockReturnValue(pending);
    act(() => root.render(<Harness />));
    await settle();
    const read = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "read",
    );
    act(() => {
      read?.click();
      read?.click();
    });
    expect(mocks.markRead).toHaveBeenCalledTimes(1);
    act(() => resolveRead(item("one", "One", "2026-12-26T16:01:00.000Z")));
    await settle();
    expect(container.querySelector("output")?.getAttribute("data-unread")).toBe("0");
  });

  it("retries the failed write rather than reloading, and clears the error on success", async () => {
    mocks.loadUnread.mockResolvedValueOnce(1).mockResolvedValue(0);
    mocks.loadInbox
      .mockResolvedValueOnce({ items: [item("one", "One", null)], nextCursor: null })
      .mockResolvedValue({
        items: [item("one", "One", "2026-12-26T16:01:00.000Z")],
        nextCursor: null,
      });
    mocks.markRead
      .mockRejectedValueOnce(new Error("denied"))
      .mockResolvedValueOnce(item("one", "One", "2026-12-26T16:01:00.000Z"));
    act(() => root.render(<Harness />));
    await settle();
    const read = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "read",
    );
    act(() => read?.click());
    await settle();
    expect(container.querySelector("[data-write-error]")?.getAttribute("data-write-error")).toBe(
      "yes",
    );
    expect(container.querySelector("output")?.getAttribute("data-unread")).toBe("1");

    const retry = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "retry",
    );
    act(() => retry?.click());
    await settle();
    expect(mocks.markRead).toHaveBeenCalledTimes(2);
    expect(container.querySelector("[data-write-error]")?.getAttribute("data-write-error")).toBe(
      "no",
    );
    expect(container.querySelector("output")?.getAttribute("data-unread")).toBe("0");
  });
});
