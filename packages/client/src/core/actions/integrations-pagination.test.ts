import { beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN_STATE } from "../admin-state";

const mocks = vi.hoisted(() => ({
  loadCommsDeliveries: vi.fn(),
  loadCommsContacts: vi.fn(),
  loadCommsInbox: vi.fn(),
  loadWebhookSubscriptions: vi.fn(),
  loadWebhookOutboundDeliveries: vi.fn(),
}));

vi.mock("../../auth/notifications-settings", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../auth/notifications-settings")>();
  return {
    ...actual,
    loadCommsDeliveries: mocks.loadCommsDeliveries,
    loadCommsContacts: mocks.loadCommsContacts,
    loadCommsInbox: mocks.loadCommsInbox,
  };
});

vi.mock("../../auth/webhooks-settings", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../auth/webhooks-settings")>();
  return {
    ...actual,
    loadWebhookSubscriptions: mocks.loadWebhookSubscriptions,
    loadWebhookOutboundDeliveries: mocks.loadWebhookOutboundDeliveries,
  };
});

import { integrationsActions, resetIntegrationsPagersForTests } from "./integrations";

const INTEGRATIONS = ADMIN_STATE.integrations;

function page(items: Array<{ id: string }>, nextCursor: string | null) {
  return { items, nextCursor };
}

function deferred<T>() {
  let resolve: ((value: T) => void) | undefined;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve: resolve as (value: T) => void };
}

function harness() {
  const state: Record<string, unknown> = {};
  return {
    state,
    setState: (path: string, value: unknown) => {
      state[path] = value;
    },
  };
}

beforeEach(() => {
  resetIntegrationsPagersForTests();
  for (const mock of Object.values(mocks)) mock.mockReset();
});

describe("comms deliveries", () => {
  it("does not add history on a failed Next and keeps the current page", async () => {
    mocks.loadCommsDeliveries
      .mockResolvedValueOnce(page([{ id: "d1" }], "cursor-2"))
      .mockRejectedValueOnce(new Error("network down"));
    const { state, setState } = harness();
    const stateKey = INTEGRATIONS.commsDeliveries;

    await integrationsActions.loadCommsDeliveries({}, setState);
    await integrationsActions.nextCommsDeliveriesPage({}, setState);

    expect(state[stateKey.loaded]).toEqual(page([{ id: "d1" }], "cursor-2"));
    expect(state[stateKey.cursors]).toEqual([null]);
    expect(state[stateKey.error]).toBe("network down");
    expect(mocks.loadCommsDeliveries).toHaveBeenLastCalledWith(
      expect.objectContaining({ cursor: "cursor-2", includeEvents: true }),
    );
  });

  it("discards a stale response for the previous status filter", async () => {
    const oldResponse = deferred<ReturnType<typeof page>>();
    mocks.loadCommsDeliveries.mockImplementation((query: { status?: string }) =>
      query.status === "queued"
        ? oldResponse.promise
        : Promise.resolve(page([{ id: "failed-1" }], null)),
    );
    const { state, setState } = harness();
    const stateKey = INTEGRATIONS.commsDeliveries;

    const stale = integrationsActions.loadCommsDeliveries({ status: "queued" }, setState);
    await integrationsActions.loadCommsDeliveries({ status: "failed" }, setState);
    oldResponse.resolve(page([{ id: "queued-1" }], "old-cursor"));
    await stale;

    expect(state[stateKey.loaded]).toEqual(page([{ id: "failed-1" }], null));
    expect(state[stateKey.cursors]).toEqual([null]);
    expect(state[stateKey.error]).toBeNull();
  });

  it("keeps rows, nextCursor and history when a reload fails", async () => {
    mocks.loadCommsDeliveries
      .mockResolvedValueOnce(page([{ id: "d1" }], "cursor-2"))
      .mockResolvedValueOnce(page([{ id: "d2" }], "cursor-3"))
      .mockRejectedValueOnce(new Error("reload failed"));
    const { state, setState } = harness();
    const stateKey = INTEGRATIONS.commsDeliveries;

    await integrationsActions.loadCommsDeliveries({}, setState);
    await integrationsActions.nextCommsDeliveriesPage({}, setState);
    await integrationsActions.reloadCommsDeliveries({}, setState);

    expect(state[stateKey.loaded]).toEqual(page([{ id: "d2" }], "cursor-3"));
    expect(state[stateKey.cursors]).toEqual([null, "cursor-2"]);
    expect(state[stateKey.error]).toBe("reload failed");
  });
});

describe("comms contacts and inbox", () => {
  it("keeps contacts rows and history when Next fails", async () => {
    mocks.loadCommsContacts
      .mockResolvedValueOnce(page([{ id: "c1" }], "cursor-2"))
      .mockRejectedValueOnce(new Error("contacts down"));
    const { state, setState } = harness();
    const stateKey = INTEGRATIONS.commsContacts;

    await integrationsActions.loadCommsContacts({}, setState);
    await integrationsActions.nextCommsContactsPage({}, setState);

    expect(state[stateKey.loaded]).toEqual(page([{ id: "c1" }], "cursor-2"));
    expect(state[stateKey.cursors]).toEqual([null]);
    expect(state[stateKey.error]).toBe("contacts down");
  });

  it("keeps inbox rows and history when Previous fails after a successful Next", async () => {
    mocks.loadCommsInbox
      .mockResolvedValueOnce(page([{ id: "i1" }], "cursor-2"))
      .mockResolvedValueOnce(page([{ id: "i2" }], "cursor-3"))
      .mockRejectedValueOnce(new Error("inbox down"));
    const { state, setState } = harness();
    const stateKey = INTEGRATIONS.commsInbox;

    await integrationsActions.loadCommsInbox({ unreadOnly: true }, setState);
    await integrationsActions.nextCommsInboxPage({}, setState);
    expect(state[stateKey.cursors]).toEqual([null, "cursor-2"]);

    await integrationsActions.previousCommsInboxPage({}, setState);

    expect(state[stateKey.loaded]).toEqual(page([{ id: "i2" }], "cursor-3"));
    expect(state[stateKey.cursors]).toEqual([null, "cursor-2"]);
    expect(state[stateKey.error]).toBe("inbox down");
  });
});

describe("webhooks", () => {
  it("keeps subscriptions and their history when Next fails", async () => {
    mocks.loadWebhookSubscriptions
      .mockResolvedValueOnce(page([{ id: "w1" }], "cursor-2"))
      .mockRejectedValueOnce(new Error("webhooks down"));
    const { state, setState } = harness();
    const stateKey = INTEGRATIONS.webhooks;

    await integrationsActions.loadWebhookSubscriptions({}, setState);
    await integrationsActions.nextWebhookSubscriptionsPage({}, setState);

    expect(state[stateKey.loaded]).toEqual([{ id: "w1" }]);
    expect(state[stateKey.nextCursor]).toBe("cursor-2");
    expect(state[stateKey.cursors]).toEqual([null]);
    expect(state[stateKey.error]).toBe("webhooks down");
  });

  it("keeps deliveries and their history when Next fails", async () => {
    mocks.loadWebhookOutboundDeliveries
      .mockResolvedValueOnce(page([{ id: "wd1" }], "cursor-2"))
      .mockRejectedValueOnce(new Error("deliveries down"));
    const { state, setState } = harness();
    const stateKey = INTEGRATIONS.webhookDeliveries;

    await integrationsActions.loadWebhookOutboundDeliveries({}, setState);
    await integrationsActions.nextWebhookDeliveriesPage({}, setState);

    expect(state[stateKey.loaded]).toEqual([{ id: "wd1" }]);
    expect(state[stateKey.nextCursor]).toBe("cursor-2");
    expect(state[stateKey.cursors]).toEqual([null]);
    expect(state[stateKey.error]).toBe("deliveries down");
  });
});
