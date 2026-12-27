import {
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import type { ComponentCtx } from "../types";
import { commerceActions } from "./actions";
import { commerceComponentSchemas } from "./catalog-schemas";
import type {
  CommerceOrder,
  CommerceOrderPage,
  CommerceOrderSearchInput,
  CommerceOrderStatus,
  CommerceOrderSummary,
} from "./orders-admin-api";
import { isCommerceOrdersConflictError, isCommerceOrdersPermissionError } from "./orders-admin-api";
import { formatMinorAmount } from "./product-catalog";

type OrdersAdminProps = import("@noname/catalog").CommerceComponentProps<"OrdersAdmin">;

type SearchDraft = {
  search: string;
  status: "" | CommerceOrderStatus;
  currency: string;
  createdAfter: string;
  createdBefore: string;
};

type OrderAction = "cancel" | "fulfill" | "refund";

type RefundAmountDraft =
  { kind: "empty" } | { kind: "valid"; amountMinor: number } | { kind: "invalid" };

function parseRefundAmountDraft(value: string): RefundAmountDraft {
  const raw = value.trim();
  if (!raw) return { kind: "empty" };
  if (!/^\d+$/.test(raw)) return { kind: "invalid" };
  const amountMinor = Number(raw);
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) return { kind: "invalid" };
  return { kind: "valid", amountMinor };
}

const emptySearch: SearchDraft = {
  search: "",
  status: "",
  currency: "",
  createdAfter: "",
  createdBefore: "",
};

const PAGE_SIZE = 25;

export function OrdersAdmin({ props: rawProps }: ComponentCtx<OrdersAdminProps>) {
  // Persisted layout blocks may predate newer labels; apply catalog defaults at render time.
  const props = commerceComponentSchemas.OrdersAdmin.props.parse(rawProps);
  const [rows, setRows] = useState<CommerceOrderSummary[]>([]);
  const [selected, setSelected] = useState<CommerceOrder | null>(null);
  const [draft, setDraft] = useState<SearchDraft>(emptySearch);
  const [filters, setFilters] = useState<SearchDraft>(emptySearch);
  const [cursorStack, setCursorStack] = useState<Array<string | undefined>>([undefined]);
  const [pageIndex, setPageIndex] = useState(0);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [actionLoading, setActionLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);
  const [pendingAction, setPendingAction] = useState<OrderAction | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [cancelReason, setCancelReason] = useState("");
  const [fulfillmentReference, setFulfillmentReference] = useState("");
  const [carrier, setCarrier] = useState("");
  const [trackingNumber, setTrackingNumber] = useState("");
  const [refundReason, setRefundReason] = useState("");
  const [refundAmountDraft, setRefundAmountDraft] = useState("");
  const dismissRef = useRef<HTMLButtonElement>(null);
  const actionTriggerRef = useRef<HTMLButtonElement | null>(null);

  const activeCursor = cursorStack[pageIndex];

  const loadOrders = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const input: CommerceOrderSearchInput = {
        search: filters.search.trim() || undefined,
        status: filters.status || undefined,
        currency: filters.currency.trim().toUpperCase() || undefined,
        createdAfter: toDateBoundary(filters.createdAfter, false),
        createdBefore: toDateBoundary(filters.createdBefore, true),
        cursor: activeCursor,
        limit: PAGE_SIZE,
      };
      const page: CommerceOrderPage = await commerceActions.loadOrdersAdmin(input);
      setRows(page.items);
      setNextCursor(page.nextCursor);
    } catch (cause) {
      setRows([]);
      setNextCursor(null);
      setError(errorMessage(cause, props.forbiddenLabel));
    } finally {
      setLoading(false);
    }
  }, [activeCursor, filters, props.forbiddenLabel]);

  useEffect(() => {
    void loadOrders();
  }, [loadOrders]);

  async function handleActionError(cause: unknown, orderId: string): Promise<string> {
    const message = errorMessage(cause, props.forbiddenLabel);
    if (!isCommerceOrdersConflictError(cause)) {
      setDetailError(message);
      return message;
    }

    setDetailLoading(true);
    try {
      setSelected(await commerceActions.loadOrderDetail({ orderId }));
    } catch {
      // Keep the last authorized detail snapshot if a refresh is unavailable.
    } finally {
      setDetailLoading(false);
    }
    await loadOrders();
    const staleMessage = `${props.staleRevisionLabel} ${message}`;
    setDetailError(staleMessage);
    return staleMessage;
  }

  async function selectOrder(row: CommerceOrderSummary) {
    setSelected(null);
    setDetailLoading(true);
    setDetailError(null);
    setActionSuccess(null);
    setPendingAction(null);
    setActionError(null);
    resetActionDrafts();
    try {
      const order = await commerceActions.loadOrderDetail({ orderId: row.id });
      setSelected(order);
    } catch (cause) {
      setDetailError(errorMessage(cause, props.forbiddenLabel));
    } finally {
      setDetailLoading(false);
    }
  }

  function applyFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPageIndex(0);
    setCursorStack([undefined]);
    setFilters({ ...draft });
  }

  function clearFilters() {
    setDraft(emptySearch);
    setPageIndex(0);
    setCursorStack([undefined]);
    setFilters(emptySearch);
  }

  function goToNextPage() {
    if (!nextCursor) return;
    setCursorStack((previous) => [...previous.slice(0, pageIndex + 1), nextCursor]);
    setPageIndex((previous) => previous + 1);
  }

  function goToPreviousPage() {
    setPageIndex((previous) => Math.max(0, previous - 1));
  }

  async function submitCancellation(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected || actionLoading) return;
    const reason = cancelReason.trim();
    if (reason.length < 3) {
      setActionError(props.reasonRequiredLabel);
      return;
    }

    setActionLoading(true);
    setActionError(null);
    setDetailError(null);
    setActionSuccess(null);
    try {
      const updated = await commerceActions.cancelOrder({
        orderId: selected.id,
        expectedRevision: selected.revision,
        reason,
      });
      setSelected({ ...selected, ...updated });
      setRows((current) => current.map((row) => (row.id === updated.id ? updated : row)));
      resetActionDrafts();
      setPendingAction(null);
      try {
        setSelected(await commerceActions.loadOrderDetail({ orderId: updated.id }));
      } catch (detailCause) {
        setDetailError(errorMessage(detailCause, props.forbiddenLabel));
      }
      await loadOrders();
      setActionSuccess(props.actionSuccessLabel);
    } catch (cause) {
      const message = await handleActionError(cause, selected.id);
      if (isCommerceOrdersConflictError(cause)) {
        setPendingAction(null);
        resetActionDrafts();
      } else {
        setActionError(message);
      }
    } finally {
      setActionLoading(false);
    }
  }

  async function submitFulfillment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected || actionLoading) return;

    setActionLoading(true);
    setActionError(null);
    setDetailError(null);
    setActionSuccess(null);
    try {
      const updated = await commerceActions.fulfillOrder({
        orderId: selected.id,
        expectedRevision: selected.revision,
        fulfillmentReference: fulfillmentReference.trim() || undefined,
        carrier: carrier.trim() || undefined,
        trackingNumber: trackingNumber.trim() || undefined,
      });
      setSelected({ ...selected, ...updated });
      setRows((current) => current.map((row) => (row.id === updated.id ? updated : row)));
      resetActionDrafts();
      setPendingAction(null);
      try {
        setSelected(await commerceActions.loadOrderDetail({ orderId: updated.id }));
      } catch (detailCause) {
        setDetailError(errorMessage(detailCause, props.forbiddenLabel));
      }
      await loadOrders();
      setActionSuccess(props.actionSuccessLabel);
    } catch (cause) {
      const message = await handleActionError(cause, selected.id);
      if (isCommerceOrdersConflictError(cause)) {
        setPendingAction(null);
        resetActionDrafts();
      } else {
        setActionError(message);
      }
    } finally {
      setActionLoading(false);
    }
  }

  async function submitRefund(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected || actionLoading) return;
    const parsedAmount = parseRefundAmountDraft(refundAmountDraft);
    if (parsedAmount.kind === "invalid") {
      setActionError(props.refundAmountInvalidLabel);
      return;
    }

    setActionLoading(true);
    setActionError(null);
    setDetailError(null);
    setActionSuccess(null);
    try {
      const updated = await commerceActions.refundOrder({
        orderId: selected.id,
        expectedRevision: selected.revision,
        amountMinor: parsedAmount.kind === "valid" ? parsedAmount.amountMinor : undefined,
        reason: refundReason.trim() || undefined,
      });
      setSelected({ ...selected, ...updated });
      setRows((current) => current.map((row) => (row.id === updated.id ? updated : row)));
      resetActionDrafts();
      setPendingAction(null);
      try {
        setSelected(await commerceActions.loadOrderDetail({ orderId: updated.id }));
      } catch (detailCause) {
        setDetailError(errorMessage(detailCause, props.forbiddenLabel));
      }
      await loadOrders();
      setActionSuccess(props.actionSuccessLabel);
    } catch (cause) {
      const message = await handleActionError(cause, selected.id);
      if (isCommerceOrdersConflictError(cause)) {
        setPendingAction(null);
        resetActionDrafts();
      } else {
        setActionError(message);
      }
    } finally {
      setActionLoading(false);
    }
  }

  function closeActionDialog() {
    if (actionLoading) return;
    setPendingAction(null);
    setActionError(null);
    setDetailError(null);
    resetActionDrafts();
  }

  function resetActionDrafts() {
    setCancelReason("");
    setFulfillmentReference("");
    setCarrier("");
    setTrackingNumber("");
    setRefundReason("");
    setRefundAmountDraft("");
  }

  function openAction(action: OrderAction) {
    setDetailError(null);
    setActionError(null);
    setPendingAction(action);
  }

  const canCancel =
    selected?.status === "paid" && selected.fulfillmentStatus.toLowerCase() !== "fulfilled";
  const canFulfill =
    selected?.status === "paid" && selected.fulfillmentStatus.toLowerCase() !== "fulfilled";
  const canRefund =
    selected?.status === "paid" && selected.fulfillmentStatus.toLowerCase() === "fulfilled";
  const parsedRefundAmount = parseRefundAmountDraft(refundAmountDraft);

  return (
    <div className="space-y-6">
      {error ? <p className="rounded-md border border-destructive p-3 text-sm">{error}</p> : null}
      {detailError ? (
        <p className="rounded-md border border-destructive p-3 text-sm">{detailError}</p>
      ) : null}
      {actionSuccess ? (
        <p className="rounded-md border border-emerald-600 p-3 text-sm">{actionSuccess}</p>
      ) : null}
      <div className="flex justify-end">
        <button
          type="button"
          className="rounded-md border px-3 py-2 text-sm"
          disabled={loading}
          onClick={() => void loadOrders()}
        >
          {loading ? props.refreshingLabel : props.refreshLabel}
        </button>
      </div>
      <section className="rounded-lg border bg-card p-5">
        <h2 className="text-lg font-semibold">{props.title}</h2>
        {props.description ? (
          <p className="mt-1 text-sm text-muted-foreground">{props.description}</p>
        ) : null}
        <form className="mt-4 grid gap-3 md:grid-cols-3" onSubmit={applyFilters}>
          <label className="grid gap-1 text-sm">
            <span>{props.searchLabel}</span>
            <input
              className="rounded-md border bg-background px-3 py-2"
              placeholder={props.searchPlaceholder}
              value={draft.search}
              onChange={(event) => setDraft((value) => ({ ...value, search: event.target.value }))}
            />
          </label>
          <label className="grid gap-1 text-sm">
            <span>{props.statusFilterLabel}</span>
            <select
              className="rounded-md border bg-background px-3 py-2"
              value={draft.status}
              onChange={(event) =>
                setDraft((value) => ({
                  ...value,
                  status: event.target.value as SearchDraft["status"],
                }))
              }
            >
              <option value="">{props.allStatusLabel}</option>
              <option value="paid">{props.paidStatusLabel}</option>
              <option value="cancelled">{props.cancelledStatusLabel}</option>
              <option value="fulfilled">{props.fulfilledStatusLabel}</option>
            </select>
          </label>
          <label className="grid gap-1 text-sm">
            <span>{props.currencyFilterLabel}</span>
            <input
              className="rounded-md border bg-background px-3 py-2 uppercase"
              maxLength={3}
              placeholder="CAD"
              value={draft.currency}
              onChange={(event) =>
                setDraft((value) => ({ ...value, currency: event.target.value }))
              }
            />
          </label>
          <label className="grid gap-1 text-sm">
            <span>{props.createdAfterLabel}</span>
            <input
              className="rounded-md border bg-background px-3 py-2"
              type="date"
              value={draft.createdAfter}
              onChange={(event) =>
                setDraft((value) => ({ ...value, createdAfter: event.target.value }))
              }
            />
          </label>
          <label className="grid gap-1 text-sm">
            <span>{props.createdBeforeLabel}</span>
            <input
              className="rounded-md border bg-background px-3 py-2"
              type="date"
              value={draft.createdBefore}
              onChange={(event) =>
                setDraft((value) => ({ ...value, createdBefore: event.target.value }))
              }
            />
          </label>
          <div className="flex flex-wrap items-end gap-2">
            <button
              className="rounded-md bg-primary px-3 py-2 text-sm text-primary-foreground"
              type="submit"
            >
              {props.applyFiltersLabel}
            </button>
            <button
              className="rounded-md border px-3 py-2 text-sm"
              type="button"
              onClick={clearFilters}
            >
              {props.clearFiltersLabel}
            </button>
          </div>
        </form>
        {loading ? (
          <p className="mt-4 text-sm text-muted-foreground">{props.loadingLabel}</p>
        ) : rows.length === 0 ? (
          <p className="mt-4 text-sm text-muted-foreground">{props.emptyLabel}</p>
        ) : (
          <div className="mt-4 overflow-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b text-muted-foreground">
                  <th className="p-2">{props.orderColumnHeader}</th>
                  <th className="p-2">{props.amountColumnHeader}</th>
                  <th className="p-2">{props.currencyColumnHeader}</th>
                  <th className="p-2">{props.statusLabel}</th>
                  <th className="p-2">{props.paymentColumnHeader}</th>
                  <th className="p-2">{props.dateColumnHeader}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.id} className="border-b hover:bg-muted/50">
                    <td className="p-2">
                      <button
                        type="button"
                        className="font-mono text-xs underline-offset-4 hover:underline"
                        onClick={() => void selectOrder(row)}
                      >
                        {row.orderRef || row.id}
                      </button>
                    </td>
                    <td className="p-2">{formatOrderAmount(row)}</td>
                    <td className="p-2">{row.currency.toUpperCase()}</td>
                    <td className="p-2">{displayStatus(row.status, props)}</td>
                    <td className="p-2">{displayStatus(row.paymentStatus, props)}</td>
                    <td className="p-2">{formatDate(row.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <nav className="mt-4 flex justify-between" aria-label={props.title}>
          <button
            type="button"
            className="rounded-md border px-3 py-2 text-sm disabled:opacity-50"
            disabled={loading || pageIndex === 0}
            onClick={goToPreviousPage}
          >
            {props.previousPageLabel}
          </button>
          <button
            type="button"
            className="rounded-md border px-3 py-2 text-sm disabled:opacity-50"
            disabled={loading || !nextCursor}
            onClick={goToNextPage}
          >
            {props.nextPageLabel}
          </button>
        </nav>
      </section>
      {detailLoading ? (
        <p className="rounded-md border bg-card p-4 text-sm text-muted-foreground">
          {props.linksLoadingLabel}
        </p>
      ) : null}
      {selected ? (
        <section className="rounded-lg border bg-card p-5">
          <h2 className="text-lg font-semibold">{props.detailsTitle}</h2>
          {props.detailsDescription ? (
            <p className="mt-1 text-sm text-muted-foreground">{props.detailsDescription}</p>
          ) : null}
          {selected.detailCompleteness === "partial" ? (
            <p className="mt-2 rounded-md bg-muted p-3 text-sm">{props.partialDetailsLabel}</p>
          ) : null}
          <dl className="mt-4 grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-3">
            <Detail label={props.orderRefLabel} value={selected.orderRef || selected.id} />
            <Detail label={props.statusLabel} value={displayStatus(selected.status, props)} />
            <Detail
              label={props.paymentStatusLabel}
              value={displayStatus(selected.paymentStatus, props)}
            />
            <Detail
              label={props.fulfillmentStatusLabel}
              value={displayStatus(selected.fulfillmentStatus, props)}
            />
            <Detail label={props.paymentColumnHeader} value={selected.paymentRef || "—"} />
            <Detail label={props.amountColumnHeader} value={formatOrderAmount(selected)} />
            <Detail label={props.dateColumnHeader} value={formatDate(selected.createdAt)} />
          </dl>
          <h3 className="mt-6 text-sm font-semibold">{props.lineItemsTitle}</h3>
          {selected.lineItems.length === 0 ? (
            <p className="mt-2 text-sm text-muted-foreground">{props.noLineItemsLabel}</p>
          ) : (
            <div className="mt-2 overflow-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b text-muted-foreground">
                    <th className="p-2">{props.itemLabel}</th>
                    <th className="p-2">{props.quantityLabel}</th>
                    <th className="p-2">{props.unitPriceLabel}</th>
                    <th className="p-2">{props.lineTotalLabel}</th>
                  </tr>
                </thead>
                <tbody>
                  {selected.lineItems.map((item) => (
                    <tr className="border-b" key={`${selected.id}-line-${lineItemKey(item)}`}>
                      <td className="p-2">
                        {lineItemValue(item, ["title", "name", "productName", "productId"]) ||
                          props.itemLabel}
                      </td>
                      <td className="p-2">{lineItemValue(item, ["quantity"]) || "—"}</td>
                      <td className="p-2">
                        {formatLineAmount(
                          item,
                          ["unitAmountMinor", "unitPriceMinor", "priceMinor"],
                          selected,
                        )}
                      </td>
                      <td className="p-2">
                        {formatLineAmount(
                          item,
                          ["lineAmountMinor", "lineTotalMinor", "totalMinor", "amountMinor"],
                          selected,
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="mt-6 flex flex-wrap gap-2">
            {canCancel ? (
              <button
                type="button"
                className="rounded-md border border-destructive px-3 py-2 text-sm text-destructive disabled:opacity-50"
                disabled={actionLoading}
                onClick={(event) => {
                  actionTriggerRef.current = event.currentTarget;
                  openAction("cancel");
                }}
              >
                {props.cancelButtonLabel}
              </button>
            ) : null}
            {canFulfill ? (
              <button
                type="button"
                className="rounded-md border px-3 py-2 text-sm disabled:opacity-50"
                disabled={actionLoading}
                onClick={(event) => {
                  actionTriggerRef.current = event.currentTarget;
                  openAction("fulfill");
                }}
              >
                {props.fulfillButtonLabel}
              </button>
            ) : null}
            {canRefund ? (
              <button
                type="button"
                className="rounded-md border border-emerald-600 px-3 py-2 text-sm text-emerald-600 disabled:opacity-50"
                disabled={actionLoading}
                onClick={(event) => {
                  actionTriggerRef.current = event.currentTarget;
                  openAction("refund");
                }}
              >
                {props.refundButtonLabel}
              </button>
            ) : null}
          </div>
          <h3 className="mt-6 text-sm font-medium">{props.evidenceRecordsLabel}</h3>
          <pre className="mt-2 overflow-auto rounded-md bg-muted p-3 text-xs">
            {JSON.stringify(
              Array.isArray(selected.evidenceRecords) ? selected.evidenceRecords : [],
              null,
              2,
            )}
          </pre>
          <h3 className="mt-4 text-sm font-medium">{props.linksTitle}</h3>
          {!Array.isArray(selected.evidenceLinks) || selected.evidenceLinks.length === 0 ? (
            <p className="mt-2 text-sm text-muted-foreground">{props.noLinksLabel}</p>
          ) : (
            <pre className="mt-2 overflow-auto rounded-md bg-muted p-3 text-xs">
              {JSON.stringify(selected.evidenceLinks, null, 2)}
            </pre>
          )}
        </section>
      ) : null}
      {selected && pendingAction === "cancel" ? (
        <OrderDialog
          title={props.cancelConfirmLabel}
          onClose={closeActionDialog}
          busy={actionLoading}
          dismissRef={dismissRef}
          returnFocusRef={actionTriggerRef}
        >
          <form className="grid gap-4" noValidate onSubmit={submitCancellation}>
            <OrderActionFacts
              props={props}
              order={selected}
              resultStateLabel={props.cancelledStatusLabel}
              consequence={filled(props.cancelConsequenceTemplate, {
                state: props.cancelledStatusLabel,
              })}
            />
            <label className="grid gap-1 text-sm">
              <span>{props.cancelReasonLabel}</span>
              <textarea
                className="min-h-24 rounded-md border bg-background px-3 py-2"
                maxLength={500}
                minLength={3}
                required
                disabled={actionLoading}
                value={cancelReason}
                onChange={(event) => {
                  setCancelReason(event.target.value);
                  setActionError(null);
                }}
              />
            </label>
            {actionError ? (
              <p role="alert" className="rounded-md border border-destructive p-3 text-sm">
                {actionError}
              </p>
            ) : null}
            <div className="flex flex-wrap justify-end gap-2">
              <button
                ref={dismissRef}
                type="button"
                className="rounded-md border px-3 py-2 text-sm"
                disabled={actionLoading}
                onClick={closeActionDialog}
              >
                {props.cancelFormCloseLabel}
              </button>
              <button
                className="rounded-md border border-destructive px-3 py-2 text-sm text-destructive disabled:opacity-50"
                type="submit"
                disabled={actionLoading}
              >
                {actionLoading ? props.cancellingLabel : props.cancelDialogConfirmLabel}
              </button>
            </div>
          </form>
        </OrderDialog>
      ) : null}
      {selected && pendingAction === "fulfill" ? (
        <OrderDialog
          title={props.fulfillConfirmLabel}
          onClose={closeActionDialog}
          busy={actionLoading}
          dismissRef={dismissRef}
          returnFocusRef={actionTriggerRef}
        >
          <form className="grid gap-4" onSubmit={submitFulfillment}>
            <OrderActionFacts
              props={props}
              order={selected}
              resultStateLabel={props.fulfilledStatusLabel}
              consequence={filled(props.fulfillConsequenceTemplate, {
                state: props.fulfilledStatusLabel,
              })}
            />
            <div className="grid gap-3 sm:grid-cols-2">
              <TextField
                label={props.fulfillmentReferenceLabel}
                value={fulfillmentReference}
                onChange={setFulfillmentReference}
                disabled={actionLoading}
              />
              <TextField
                label={props.carrierLabel}
                value={carrier}
                onChange={setCarrier}
                disabled={actionLoading}
              />
              <TextField
                label={props.trackingNumberLabel}
                value={trackingNumber}
                onChange={setTrackingNumber}
                disabled={actionLoading}
              />
            </div>
            {actionError ? (
              <p role="alert" className="rounded-md border border-destructive p-3 text-sm">
                {actionError}
              </p>
            ) : null}
            <div className="flex flex-wrap justify-end gap-2">
              <button
                ref={dismissRef}
                type="button"
                className="rounded-md border px-3 py-2 text-sm"
                disabled={actionLoading}
                onClick={closeActionDialog}
              >
                {props.cancelFormCloseLabel}
              </button>
              <button
                className="rounded-md border px-3 py-2 text-sm disabled:opacity-50"
                type="submit"
                disabled={actionLoading}
              >
                {actionLoading ? props.fulfillingLabel : props.fulfillDialogConfirmLabel}
              </button>
            </div>
          </form>
        </OrderDialog>
      ) : null}
      {selected && pendingAction === "refund" ? (
        <OrderDialog
          title={props.refundConfirmLabel}
          onClose={closeActionDialog}
          busy={actionLoading}
          dismissRef={dismissRef}
          returnFocusRef={actionTriggerRef}
        >
          <form className="grid gap-4" onSubmit={submitRefund}>
            <OrderActionFacts
              props={props}
              order={selected}
              resultStateLabel={props.refundPendingStatusLabel}
              consequence={filled(props.refundConsequenceTemplate, {
                state: props.refundPendingStatusLabel,
                refundedState: props.refundedStatusLabel,
                paidState: props.paidStatusLabel,
              })}
              refundAmount={{
                label: props.refundAmountSummaryLabel,
                value:
                  parsedRefundAmount.kind === "valid"
                    ? formatMinorAmount(
                        parsedRefundAmount.amountMinor,
                        selected.currency,
                        selected.minorUnitExponent,
                      )
                    : parsedRefundAmount.kind === "empty"
                      ? formatOrderAmount(selected)
                      : "—",
                note:
                  parsedRefundAmount.kind === "empty"
                    ? props.refundFullAmountLabel
                    : parsedRefundAmount.kind === "invalid"
                      ? props.refundAmountInvalidLabel
                      : null,
              }}
            />
            <label className="grid gap-1 text-sm">
              <span>{props.refundReasonLabel}</span>
              <textarea
                className="min-h-16 rounded-md border bg-background px-3 py-2"
                maxLength={500}
                disabled={actionLoading}
                value={refundReason}
                onChange={(event) => {
                  setRefundReason(event.target.value);
                  setActionError(null);
                }}
              />
            </label>
            <label className="grid gap-1 text-sm">
              <span>{props.refundAmountLabel}</span>
              <input
                className="rounded-md border bg-background px-3 py-2"
                type="text"
                inputMode="numeric"
                autoComplete="off"
                spellCheck={false}
                disabled={actionLoading}
                value={refundAmountDraft}
                onChange={(event) => {
                  setRefundAmountDraft(event.target.value);
                  setActionError(null);
                }}
              />
            </label>
            {actionError ? (
              <p role="alert" className="rounded-md border border-destructive p-3 text-sm">
                {actionError}
              </p>
            ) : null}
            <div className="flex flex-wrap justify-end gap-2">
              <button
                ref={dismissRef}
                type="button"
                className="rounded-md border px-3 py-2 text-sm"
                disabled={actionLoading}
                onClick={closeActionDialog}
              >
                {props.cancelFormCloseLabel}
              </button>
              <button
                className="rounded-md border px-3 py-2 text-sm disabled:opacity-50"
                type="submit"
                disabled={actionLoading}
              >
                {actionLoading ? props.refundingLabel : props.refundDialogConfirmLabel}
              </button>
            </div>
          </form>
        </OrderDialog>
      ) : null}
    </div>
  );
}

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="break-words font-medium">{value}</dd>
    </div>
  );
}

function filled(template: string, values: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in values ? String(values[key]) : match,
  );
}

function OrderDialog({
  title,
  onClose,
  busy,
  dismissRef,
  returnFocusRef,
  children,
}: {
  title: string;
  onClose: () => void;
  busy: boolean;
  dismissRef: { current: HTMLButtonElement | null };
  returnFocusRef: { current: HTMLElement | null };
  children: ReactNode;
}) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const previous = returnFocusRef.current ?? (document.activeElement as HTMLElement | null);
    const background = [...document.body.children].filter(
      (child): child is HTMLElement => child !== dialog && child instanceof HTMLElement,
    );
    const restore = background.map((element) => ({
      element,
      inert: element.hasAttribute("inert"),
      ariaHidden: element.getAttribute("aria-hidden"),
    }));
    for (const { element } of restore) {
      element.setAttribute("inert", "");
      element.setAttribute("aria-hidden", "true");
    }
    (dismissRef.current ?? dialog).focus();
    return () => {
      for (const { element, inert, ariaHidden } of restore) {
        if (inert) element.setAttribute("inert", "");
        else element.removeAttribute("inert");
        if (ariaHidden === null) element.removeAttribute("aria-hidden");
        else element.setAttribute("aria-hidden", ariaHidden);
      }
      if (previous?.isConnected) previous.focus();
    };
  }, [dismissRef, returnFocusRef]);

  function focusable(): HTMLElement[] {
    const dialog = dialogRef.current;
    if (!dialog) return [];
    return [
      ...dialog.querySelectorAll<HTMLElement>(
        'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
      ),
    ].filter((element) => !element.hasAttribute("disabled"));
  }

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      if (busy) return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key !== "Tab") return;
    const elements = focusable();
    if (elements.length === 0) return;
    const first = elements[0] as HTMLElement;
    const last = elements[elements.length - 1] as HTMLElement;
    const active = document.activeElement;
    if (event.shiftKey && (active === first || active === dialogRef.current)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    } else if (!dialogRef.current?.contains(active)) {
      event.preventDefault();
      first.focus();
    }
  };

  return createPortal(
    <div
      ref={dialogRef}
      role="alertdialog"
      aria-modal="true"
      aria-labelledby={titleId}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
    >
      <div className="max-h-[90vh] w-full max-w-2xl overflow-auto rounded-lg border border-border bg-background p-4 text-sm text-foreground shadow-lg">
        <h2 id={titleId} className="text-base font-semibold">
          {title}
        </h2>
        <div className="mt-3">{children}</div>
      </div>
    </div>,
    document.body,
  );
}

function OrderActionFacts({
  props,
  order,
  resultStateLabel,
  consequence,
  refundAmount,
}: {
  props: OrdersAdminProps;
  order: CommerceOrder;
  resultStateLabel: string;
  consequence: string;
  refundAmount?: { label: string; value: string; note: string | null };
}) {
  return (
    <div className="grid gap-3">
      <dl className="grid gap-2 sm:grid-cols-2">
        <Detail label={props.orderRefLabel} value={order.orderRef || order.id} />
        <Detail label={props.amountColumnHeader} value={formatOrderAmount(order)} />
        <Detail label={props.currencyColumnHeader} value={order.currency.toUpperCase()} />
        <Detail label={props.consequenceResultLabel} value={resultStateLabel} />
        {refundAmount ? <Detail label={refundAmount.label} value={refundAmount.value} /> : null}
      </dl>
      {refundAmount?.note ? (
        <p className="text-xs text-muted-foreground">{refundAmount.note}</p>
      ) : null}
      <div>
        <h3 className="text-sm font-medium">{props.lineItemsTitle}</h3>
        {order.lineItems.length === 0 ? (
          <p className="mt-2 text-sm text-muted-foreground">{props.noLineItemsLabel}</p>
        ) : (
          <div className="mt-2 overflow-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b text-muted-foreground">
                  <th className="p-2">{props.itemLabel}</th>
                  <th className="p-2">{props.quantityLabel}</th>
                  <th className="p-2">{props.lineTotalLabel}</th>
                </tr>
              </thead>
              <tbody>
                {order.lineItems.map((item) => (
                  <tr className="border-b" key={`${order.id}-dialog-line-${lineItemKey(item)}`}>
                    <td className="p-2">
                      {lineItemValue(item, ["title", "name", "productName", "productId"]) ||
                        props.itemLabel}
                    </td>
                    <td className="p-2">{lineItemValue(item, ["quantity"]) || "—"}</td>
                    <td className="p-2">
                      {formatLineAmount(
                        item,
                        ["lineAmountMinor", "lineTotalMinor", "totalMinor", "amountMinor"],
                        order,
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <p className="rounded-md border border-destructive p-3 text-sm text-destructive">
        {consequence}
      </p>
    </div>
  );
}

function TextField({
  label,
  value,
  onChange,
  disabled = false,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  return (
    <label className="grid gap-1 text-sm">
      <span>{label}</span>
      <input
        className="rounded-md border bg-background px-3 py-2"
        value={value}
        maxLength={200}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  );
}

function displayStatus(value: string | null | undefined, props: OrdersAdminProps): string {
  switch (value?.trim().toLowerCase()) {
    case "paid":
      return props.paidStatusLabel;
    case "cancelled":
    case "canceled":
      return props.cancelledStatusLabel;
    case "fulfilled":
      return props.fulfilledStatusLabel;
    case "unfulfilled":
      return props.unfulfilledStatusLabel;
    case "refund_pending":
      return props.refundPendingStatusLabel;
    case "refunded":
      return props.refundedStatusLabel;
    default:
      return "—";
  }
}

function formatOrderAmount(order: CommerceOrderSummary): string {
  if (typeof order.amountMinor !== "number") return "—";
  try {
    return formatMinorAmount(order.amountMinor, order.currency, order.minorUnitExponent);
  } catch {
    return "—";
  }
}

function formatLineAmount(
  item: Record<string, unknown>,
  keys: string[],
  order: CommerceOrderSummary,
): string {
  for (const key of keys) {
    const amount = item[key];
    if (typeof amount === "number" && Number.isSafeInteger(amount)) {
      try {
        return formatMinorAmount(amount, order.currency, order.minorUnitExponent);
      } catch {
        return "—";
      }
    }
  }
  return "—";
}

function lineItemValue(item: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const value = item[key];
    if (typeof value === "string" || typeof value === "number") return String(value);
  }
  return "";
}

function lineItemKey(item: Record<string, unknown>): string {
  return lineItemValue(item, ["id", "lineItemId", "lineId", "sku"]) || JSON.stringify(item);
}

function formatDate(value: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString();
}

function toDateBoundary(value: string, endOfDay: boolean): string | undefined {
  if (!value) return undefined;
  const time = endOfDay ? "23:59:59.999" : "00:00:00.000";
  return new Date(`${value}T${time}Z`).toISOString();
}

function errorMessage(cause: unknown, forbiddenLabel: string): string {
  if (isCommerceOrdersPermissionError(cause)) return forbiddenLabel;
  return cause instanceof Error ? cause.message : "Orders request failed";
}
