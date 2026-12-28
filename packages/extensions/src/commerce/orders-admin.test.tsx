// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ordersAdminLabels } from "./admin-panel";
import { OrdersAdmin } from "./orders-admin";

const mocks = vi.hoisted(() => ({
  loadOrdersAdmin: vi.fn(),
  loadOrderDetail: vi.fn(),
  cancelOrder: vi.fn(),
  fulfillOrder: vi.fn(),
  refundOrder: vi.fn(),
}));

vi.mock("./actions", () => ({ commerceActions: mocks }));

const SUMMARY = {
  id: "order-1",
  orderRef: "ORD-1001",
  status: "paid",
  paymentStatus: "paid",
  fulfillmentStatus: "unfulfilled",
  paymentRef: "pi_test_123",
  amountMinor: 5000,
  currency: "CAD",
  minorUnitExponent: 2,
  lineItems: [],
  detailCompleteness: "complete" as const,
  createdAt: "2026-12-01T12:00:00.000Z",
  updatedAt: null,
  revision: 2,
};

const LINE_ITEMS = [
  {
    id: "line-1",
    title: "Yoga mat",
    quantity: 2,
    unitAmountMinor: 1500,
    lineAmountMinor: 3000,
  },
  {
    id: "line-2",
    title: "Blocks",
    quantity: 2,
    unitAmountMinor: 1000,
    lineAmountMinor: 2000,
  },
];

const DETAIL = {
  ...SUMMARY,
  lineItems: LINE_ITEMS,
  evidenceRecords: [],
  evidenceLinks: [],
};

const FULFILLED_DETAIL = {
  ...DETAIL,
  status: "fulfilled",
  fulfillmentStatus: "fulfilled",
};

const PAGE = { items: [SUMMARY], nextCursor: null };

const SECOND_SUMMARY = {
  ...SUMMARY,
  id: "order-2",
  orderRef: "ORD-1002",
  amountMinor: 7500,
};

const SECOND_DETAIL = {
  ...SECOND_SUMMARY,
  lineItems: [
    {
      id: "line-3",
      title: "Strap",
      quantity: 1,
      unitAmountMinor: 2500,
      lineAmountMinor: 2500,
    },
  ],
  evidenceRecords: [],
  evidenceLinks: [],
};

const TWO_ORDER_PAGE = { items: [SUMMARY, SECOND_SUMMARY], nextCursor: null };

let container: HTMLDivElement;
let root: Root;
let confirmMock: ReturnType<typeof vi.fn>;

async function flush(): Promise<void> {
  for (let index = 0; index < 12; index += 1) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

async function click(element: HTMLElement): Promise<void> {
  await act(async () => {
    element.click();
    await flush();
  });
}

async function renderOrders(): Promise<void> {
  await act(async () => {
    root.render(
      <OrdersAdmin
        props={{
          title: "Orders",
          description: "Browse paid commerce orders.",
          ...ordersAdminLabels,
        }}
        emit={() => undefined}
      />,
    );
    await flush();
  });
}

function button(text: string, scope: ParentNode = container): HTMLButtonElement {
  const found = [...scope.querySelectorAll("button")].find(
    (candidate) => candidate.textContent?.trim() === text,
  );
  if (!found) throw new Error(`button ${text} not rendered`);
  return found;
}

function dialog(): HTMLElement | null {
  return document.querySelector('[role="alertdialog"]');
}

function dialogRequired(): HTMLElement {
  const found = dialog();
  if (!found) throw new Error("consequence dialog not rendered");
  return found;
}

async function selectOrder(): Promise<void> {
  await click(button(SUMMARY.orderRef));
  expect(mocks.loadOrderDetail).toHaveBeenCalledWith({ orderId: SUMMARY.id });
}

async function selectOrderRow(summary: { id: string; orderRef: string }): Promise<void> {
  await click(button(summary.orderRef));
  expect(mocks.loadOrderDetail).toHaveBeenCalledWith({ orderId: summary.id });
}

function fieldByLabel(scope: ParentNode, text: string, suffix = ""): HTMLElement {
  const label = [...scope.querySelectorAll("label")].find((candidate) =>
    candidate.textContent?.includes(text),
  );
  const field = label?.querySelector<HTMLElement>(
    suffix === "textarea" ? "textarea" : suffix === "input" ? "input" : "textarea, input",
  );
  if (!field) throw new Error(`field labelled ${text} not rendered`);
  return field;
}

async function setField(field: HTMLElement, value: string): Promise<void> {
  const prototype =
    field instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
  await act(async () => {
    setter?.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
    await flush();
  });
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  for (const mock of Object.values(mocks)) mock.mockReset();
  confirmMock = vi.fn(() => true);
  Object.defineProperty(window, "confirm", { configurable: true, value: confirmMock });
  mocks.loadOrdersAdmin.mockResolvedValue(PAGE);
  mocks.loadOrderDetail.mockResolvedValue(DETAIL);
  mocks.cancelOrder.mockResolvedValue({ ...SUMMARY, status: "cancelled" });
  mocks.fulfillOrder.mockResolvedValue({ ...SUMMARY, status: "fulfilled" });
  mocks.refundOrder.mockResolvedValue({ ...SUMMARY, status: "refund_pending" });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("OrdersAdmin consequence dialogs", () => {
  it("opens one dialog for cancellation with the order facts, final state and required reason, and only acts on explicit confirm", async () => {
    await renderOrders();
    await selectOrder();

    await click(button(ordersAdminLabels.cancelButtonLabel));

    const panel = dialogRequired();
    expect(panel.textContent).toContain(ordersAdminLabels.cancelConfirmLabel);
    expect(panel.textContent).toContain(SUMMARY.orderRef);
    expect(panel.textContent).toContain("50.00");
    expect(panel.textContent).toContain("CAD");
    expect(panel.textContent).toContain("Yoga mat");
    expect(panel.textContent).toContain("Blocks");
    expect(panel.textContent).toContain(ordersAdminLabels.cancelledStatusLabel);
    expect(panel.textContent).toContain(
      ordersAdminLabels.cancelConsequenceTemplate.replace(
        "{state}",
        ordersAdminLabels.cancelledStatusLabel,
      ),
    );
    expect(fieldByLabel(panel, ordersAdminLabels.cancelReasonLabel, "textarea")).toBeTruthy();
    expect(mocks.cancelOrder).not.toHaveBeenCalled();

    // Empty reason is refused before any API call.
    await click(button(ordersAdminLabels.cancelDialogConfirmLabel, panel));
    expect(mocks.cancelOrder).not.toHaveBeenCalled();
    expect(dialogRequired().textContent).toContain(ordersAdminLabels.reasonRequiredLabel);

    await setField(
      fieldByLabel(dialogRequired(), ordersAdminLabels.cancelReasonLabel, "textarea"),
      "Customer asked",
    );
    await click(button(ordersAdminLabels.cancelDialogConfirmLabel, dialogRequired()));

    expect(mocks.cancelOrder).toHaveBeenCalledTimes(1);
    expect(mocks.cancelOrder).toHaveBeenCalledWith({
      orderId: SUMMARY.id,
      expectedRevision: SUMMARY.revision,
      reason: "Customer asked",
    });
    expect(confirmMock).not.toHaveBeenCalled();
    expect(dialog()).toBeNull();
    expect(container.textContent).toContain(ordersAdminLabels.actionSuccessLabel);
  });

  it("shows fulfillment consequences and optional fulfillment fields, and does not act when dismissed", async () => {
    await renderOrders();
    await selectOrder();

    await click(button(ordersAdminLabels.fulfillButtonLabel));

    const panel = dialogRequired();
    expect(panel.textContent).toContain(ordersAdminLabels.fulfillConfirmLabel);
    expect(panel.textContent).toContain(
      ordersAdminLabels.fulfillConsequenceTemplate.replace(
        "{state}",
        ordersAdminLabels.fulfilledStatusLabel,
      ),
    );
    expect(panel.textContent).toContain(ordersAdminLabels.fulfillmentReferenceLabel);
    expect(panel.textContent).toContain(ordersAdminLabels.carrierLabel);
    expect(panel.textContent).toContain(ordersAdminLabels.trackingNumberLabel);
    expect(mocks.fulfillOrder).not.toHaveBeenCalled();

    await click(button(ordersAdminLabels.cancelFormCloseLabel, panel));
    expect(mocks.fulfillOrder).not.toHaveBeenCalled();
    expect(dialog()).toBeNull();
    expect(container.textContent).toContain(SUMMARY.orderRef);

    await click(button(ordersAdminLabels.fulfillButtonLabel));
    const reopened = dialogRequired();
    await setField(
      fieldByLabel(reopened, ordersAdminLabels.fulfillmentReferenceLabel, "input"),
      "FEDEX-1",
    );
    await setField(fieldByLabel(reopened, ordersAdminLabels.carrierLabel, "input"), "FedEx");
    await setField(
      fieldByLabel(reopened, ordersAdminLabels.trackingNumberLabel, "input"),
      "TRACK-9",
    );
    await click(button(ordersAdminLabels.fulfillDialogConfirmLabel, reopened));

    expect(mocks.fulfillOrder).toHaveBeenCalledWith({
      orderId: SUMMARY.id,
      expectedRevision: SUMMARY.revision,
      fulfillmentReference: "FEDEX-1",
      carrier: "FedEx",
      trackingNumber: "TRACK-9",
    });
    expect(mocks.fulfillOrder).toHaveBeenCalledTimes(1);
    expect(dialog()).toBeNull();
  });

  it("names the refund amount and pending/refunded/paid outcomes, and sends the server-optional reason only when given", async () => {
    mocks.loadOrderDetail.mockResolvedValue(DETAIL);
    await renderOrders();
    await selectOrder();

    await click(button(ordersAdminLabels.refundButtonLabel));

    const panel = dialogRequired();
    expect(panel.textContent).toContain(ordersAdminLabels.refundConfirmLabel);
    expect(panel.textContent).toContain(ordersAdminLabels.refundPendingStatusLabel);
    expect(panel.textContent).toContain(ordersAdminLabels.refundedStatusLabel);
    expect(panel.textContent).toContain(ordersAdminLabels.paidStatusLabel);
    expect(panel.textContent).toContain(ordersAdminLabels.refundFullAmountLabel);
    expect(panel.textContent).toContain("50.00");
    expect(mocks.refundOrder).not.toHaveBeenCalled();

    await setField(fieldByLabel(panel, ordersAdminLabels.refundAmountLabel, "input"), "1500");
    await click(button(ordersAdminLabels.refundDialogConfirmLabel, dialogRequired()));

    expect(mocks.refundOrder).toHaveBeenCalledWith({
      orderId: SUMMARY.id,
      expectedRevision: SUMMARY.revision,
      amountMinor: 1500,
      reason: undefined,
    });
    expect(dialog()).toBeNull();
  });

  it("keeps the dialog open and shows the server error when an action fails", async () => {
    mocks.cancelOrder.mockRejectedValue(new Error("Card refund failed"));
    await renderOrders();
    await selectOrder();

    await click(button(ordersAdminLabels.cancelButtonLabel));
    await setField(
      fieldByLabel(dialogRequired(), ordersAdminLabels.cancelReasonLabel, "textarea"),
      "Customer asked",
    );
    await click(button(ordersAdminLabels.cancelDialogConfirmLabel, dialogRequired()));

    expect(mocks.cancelOrder).toHaveBeenCalledTimes(1);
    expect(dialogRequired().textContent).toContain("Card refund failed");
    expect(container.textContent).toContain("Card refund failed");
    // Only the selection loaded the detail; a non-conflict failure keeps the current snapshot.
    expect(mocks.loadOrderDetail).toHaveBeenCalledTimes(1);
  });

  it("does not offer actions that the order state does not allow", async () => {
    mocks.loadOrderDetail.mockResolvedValue(FULFILLED_DETAIL);
    await renderOrders();
    await selectOrder();

    const texts = [...container.querySelectorAll("button")].map((element) =>
      element.textContent?.trim(),
    );
    expect(texts).not.toContain(ordersAdminLabels.refundButtonLabel);
    expect(texts).not.toContain(ordersAdminLabels.cancelButtonLabel);
    expect(texts).not.toContain(ordersAdminLabels.fulfillButtonLabel);
  });

  it("offers the refund action for a real paid, unfulfilled order", async () => {
    mocks.loadOrderDetail.mockResolvedValue(DETAIL);
    await renderOrders();
    await selectOrder();
    const texts = [...container.querySelectorAll("button")].map((element) =>
      element.textContent?.trim(),
    );
    expect(texts).toContain(ordersAdminLabels.refundButtonLabel);
    expect(texts).toContain(ordersAdminLabels.cancelButtonLabel);
    expect(texts).toContain(ordersAdminLabels.fulfillButtonLabel);
  });

  it("clears cancellation and fulfillment drafts on close and when another order is selected", async () => {
    mocks.loadOrdersAdmin.mockResolvedValue(TWO_ORDER_PAGE);
    mocks.loadOrderDetail.mockImplementation(async ({ orderId }: { orderId: string }) =>
      orderId === SECOND_SUMMARY.id ? SECOND_DETAIL : DETAIL,
    );
    mocks.cancelOrder.mockResolvedValue({ ...SECOND_SUMMARY, status: "cancelled" });
    await renderOrders();
    await selectOrder();

    // Dismissing the dialog clears the draft for the same order.
    await click(button(ordersAdminLabels.cancelButtonLabel));
    await setField(
      fieldByLabel(dialogRequired(), ordersAdminLabels.cancelReasonLabel, "textarea"),
      "A cancel",
    );
    await click(button(ordersAdminLabels.cancelFormCloseLabel, dialogRequired()));
    await click(button(ordersAdminLabels.cancelButtonLabel));
    expect(
      (
        fieldByLabel(
          dialogRequired(),
          ordersAdminLabels.cancelReasonLabel,
          "textarea",
        ) as HTMLTextAreaElement
      ).value,
    ).toBe("");
    await click(button(ordersAdminLabels.cancelFormCloseLabel, dialogRequired()));

    // Drafts filled on A must not prefill B's dialog.
    await click(button(ordersAdminLabels.cancelButtonLabel));
    await setField(
      fieldByLabel(dialogRequired(), ordersAdminLabels.cancelReasonLabel, "textarea"),
      "A cancel again",
    );
    await click(button(ordersAdminLabels.cancelFormCloseLabel, dialogRequired()));
    await click(button(ordersAdminLabels.fulfillButtonLabel));
    await setField(
      fieldByLabel(dialogRequired(), ordersAdminLabels.fulfillmentReferenceLabel, "input"),
      "A ref",
    );
    await setField(
      fieldByLabel(dialogRequired(), ordersAdminLabels.carrierLabel, "input"),
      "A carrier",
    );
    await setField(
      fieldByLabel(dialogRequired(), ordersAdminLabels.trackingNumberLabel, "input"),
      "A track",
    );
    await click(button(ordersAdminLabels.cancelFormCloseLabel, dialogRequired()));

    await selectOrderRow(SECOND_SUMMARY);

    await click(button(ordersAdminLabels.cancelButtonLabel));
    expect(
      (
        fieldByLabel(
          dialogRequired(),
          ordersAdminLabels.cancelReasonLabel,
          "textarea",
        ) as HTMLTextAreaElement
      ).value,
    ).toBe("");
    await click(button(ordersAdminLabels.cancelFormCloseLabel, dialogRequired()));

    await click(button(ordersAdminLabels.fulfillButtonLabel));
    expect(
      (
        fieldByLabel(
          dialogRequired(),
          ordersAdminLabels.fulfillmentReferenceLabel,
          "input",
        ) as HTMLInputElement
      ).value,
    ).toBe("");
    expect(
      (fieldByLabel(dialogRequired(), ordersAdminLabels.carrierLabel, "input") as HTMLInputElement)
        .value,
    ).toBe("");
    expect(
      (
        fieldByLabel(
          dialogRequired(),
          ordersAdminLabels.trackingNumberLabel,
          "input",
        ) as HTMLInputElement
      ).value,
    ).toBe("");
    await click(button(ordersAdminLabels.cancelFormCloseLabel, dialogRequired()));

    // A fresh reason for B reaches the API with B's identity, never A's draft.
    await click(button(ordersAdminLabels.cancelButtonLabel));
    await setField(
      fieldByLabel(dialogRequired(), ordersAdminLabels.cancelReasonLabel, "textarea"),
      "B cancel",
    );
    await click(button(ordersAdminLabels.cancelDialogConfirmLabel, dialogRequired()));
    expect(mocks.cancelOrder).toHaveBeenCalledTimes(1);
    expect(mocks.cancelOrder).toHaveBeenCalledWith({
      orderId: SECOND_SUMMARY.id,
      expectedRevision: SECOND_SUMMARY.revision,
      reason: "B cancel",
    });
  });

  it("clears refund drafts when another order is selected and sends B's blank payload", async () => {
    mocks.loadOrdersAdmin.mockResolvedValue(TWO_ORDER_PAGE);
    mocks.loadOrderDetail.mockImplementation(async ({ orderId }: { orderId: string }) =>
      orderId === SECOND_SUMMARY.id ? SECOND_DETAIL : DETAIL,
    );
    mocks.refundOrder.mockResolvedValue({ ...SECOND_SUMMARY, status: "refund_pending" });
    await renderOrders();
    await selectOrder();

    await click(button(ordersAdminLabels.refundButtonLabel));
    await setField(
      fieldByLabel(dialogRequired(), ordersAdminLabels.refundReasonLabel, "textarea"),
      "A refund",
    );
    await setField(
      fieldByLabel(dialogRequired(), ordersAdminLabels.refundAmountLabel, "input"),
      "1500",
    );
    await click(button(ordersAdminLabels.cancelFormCloseLabel, dialogRequired()));

    await selectOrderRow(SECOND_SUMMARY);
    await click(button(ordersAdminLabels.refundButtonLabel));
    const panel = dialogRequired();
    expect(
      (fieldByLabel(panel, ordersAdminLabels.refundReasonLabel, "textarea") as HTMLTextAreaElement)
        .value,
    ).toBe("");
    expect(
      (fieldByLabel(panel, ordersAdminLabels.refundAmountLabel, "input") as HTMLInputElement).value,
    ).toBe("");

    await click(button(ordersAdminLabels.refundDialogConfirmLabel, panel));
    expect(mocks.refundOrder).toHaveBeenCalledWith({
      orderId: SECOND_SUMMARY.id,
      expectedRevision: SECOND_SUMMARY.revision,
      amountMinor: undefined,
      reason: undefined,
    });
  });

  it("rejects an explicit zero or non-integer refund amount instead of submitting a full refund", async () => {
    mocks.loadOrderDetail.mockResolvedValue(DETAIL);
    await renderOrders();
    await selectOrder();
    await click(button(ordersAdminLabels.refundButtonLabel));

    const amount = fieldByLabel(dialogRequired(), ordersAdminLabels.refundAmountLabel, "input");
    await setField(amount, "0");
    await click(button(ordersAdminLabels.refundDialogConfirmLabel, dialogRequired()));
    expect(mocks.refundOrder).not.toHaveBeenCalled();
    expect(dialogRequired().textContent).toContain(ordersAdminLabels.refundAmountInvalidLabel);

    await setField(
      fieldByLabel(dialogRequired(), ordersAdminLabels.refundAmountLabel, "input"),
      "1.5",
    );
    await click(button(ordersAdminLabels.refundDialogConfirmLabel, dialogRequired()));
    expect(mocks.refundOrder).not.toHaveBeenCalled();
    expect(dialogRequired().textContent).toContain(ordersAdminLabels.refundAmountInvalidLabel);

    await setField(
      fieldByLabel(dialogRequired(), ordersAdminLabels.refundAmountLabel, "input"),
      "1500",
    );
    await click(button(ordersAdminLabels.refundDialogConfirmLabel, dialogRequired()));
    expect(mocks.refundOrder).toHaveBeenCalledWith({
      orderId: SUMMARY.id,
      expectedRevision: SUMMARY.revision,
      amountMinor: 1500,
      reason: undefined,
    });
  });

  it("keeps a blank refund amount as the full-order default", async () => {
    mocks.loadOrderDetail.mockResolvedValue(DETAIL);
    await renderOrders();
    await selectOrder();
    await click(button(ordersAdminLabels.refundButtonLabel));
    expect(dialogRequired().textContent).toContain(ordersAdminLabels.refundFullAmountLabel);

    await click(button(ordersAdminLabels.refundDialogConfirmLabel, dialogRequired()));
    expect(mocks.refundOrder).toHaveBeenCalledWith({
      orderId: SUMMARY.id,
      expectedRevision: SUMMARY.revision,
      amountMinor: undefined,
      reason: undefined,
    });
  });

  it("focuses the safe dismiss button, keeps the background inert/aria-hidden, traps Tab and restores focus on Escape", async () => {
    await renderOrders();
    await selectOrder();
    const trigger = button(ordersAdminLabels.cancelButtonLabel);
    await click(trigger);
    const panel = dialogRequired();
    const dismiss = button(ordersAdminLabels.cancelFormCloseLabel, panel);
    expect(document.activeElement).toBe(dismiss);
    expect(container.hasAttribute("inert")).toBe(true);
    expect(container.getAttribute("aria-hidden")).toBe("true");

    const reason = fieldByLabel(panel, ordersAdminLabels.cancelReasonLabel, "textarea");
    const confirm = button(ordersAdminLabels.cancelDialogConfirmLabel, panel);
    confirm.focus();
    await act(async () => {
      panel.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
      await flush();
    });
    expect(document.activeElement).toBe(reason);

    reason.focus();
    await act(async () => {
      panel.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Tab", bubbles: true, shiftKey: true }),
      );
      await flush();
    });
    expect(document.activeElement).toBe(confirm);

    await act(async () => {
      panel.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await flush();
    });
    expect(dialog()).toBeNull();
    expect(container.hasAttribute("inert")).toBe(false);
    expect(container.getAttribute("aria-hidden")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("ignores Escape while an action is in flight and closes after it settles", async () => {
    const pending = deferred<unknown>();
    mocks.cancelOrder.mockImplementation(() => pending.promise);
    await renderOrders();
    await selectOrder();
    await click(button(ordersAdminLabels.cancelButtonLabel));
    await setField(
      fieldByLabel(dialogRequired(), ordersAdminLabels.cancelReasonLabel, "textarea"),
      "Customer asked",
    );
    await click(button(ordersAdminLabels.cancelDialogConfirmLabel, dialogRequired()));
    expect(dialog()).not.toBeNull();

    const panel = dialogRequired();
    await act(async () => {
      panel.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await flush();
    });
    expect(dialog()).not.toBeNull();

    await act(async () => {
      pending.resolve({ ...SUMMARY, status: "cancelled" });
      await flush();
    });
    expect(dialog()).toBeNull();
  });
});
