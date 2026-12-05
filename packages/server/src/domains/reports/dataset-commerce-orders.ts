import { COMMERCE_PERMISSION_KEYS } from "@noname/verticals/commerce";
import { ServiceUnavailableError } from "../../kernel/errors/domain-error";
import { csvValue } from "../../platform/utils/csv";
import type { OrderRowSource } from "../commerce/read-order-rows";
import { readClosedFilters, resolveRange } from "./dataset-filters";
import { EXPORT_TIMEZONE, formatInstant } from "./instant";
import type { ReportDataset, ReportSpec } from "./ports";

/**
 * `commerce.orders` — "email me yesterday's orders", the worked example of RFC-REPORTS-001 §5.
 *
 * **Closed filters: the range only.** `from`/`to` are the operator's axis and they push straight into the query. A
 * *status* filter is deliberately absent: fulfilment state is a second evidence record type, so filtering on it needs a
 * join nobody has written — and §5's rule for that case is "it is a new dataset, in a PR, with a permission and a PII
 * class", not a filter bolted onto this one. The state is still in the file, as a column, which is what the operator
 * reads after they have narrowed by date.
 */

export const COMMERCE_ORDERS_DATASET = "commerce.orders";

const MAX_ROWS = 10_000;

/** Column keys, in file order. The stored spec records exactly these and nothing a caller sends. */
const COLUMNS = [
  "order_ref",
  "occurred_at",
  "payment_ref",
  "payment_status",
  "fulfillment_status",
  "amount_minor",
  "currency",
  "minor_unit_exponent",
  "line_item_count",
  "detail_completeness",
  "correlation_id",
] as const;

const HEADERS: readonly string[] = [
  "Order",
  "Occurred at",
  "Payment reference",
  "Payment status",
  "Fulfilment status",
  "Amount (minor units)",
  "Currency",
  "Minor unit exponent",
  "Line items",
  "Detail",
  "Correlation",
];

export function createCommerceOrdersDataset(source: OrderRowSource | null): ReportDataset {
  const requireSource = (): OrderRowSource => {
    if (!source) {
      // Fail loud and blame the deployment, not the caller: an unwired dataset is a composition mistake, and answering
      // "unknown dataset" would send the operator looking for a typo in a name that is correct.
      throw new ServiceUnavailableError(
        `${COMMERCE_ORDERS_DATASET} is not configured on this deployment`,
        {
          dataset: COMMERCE_ORDERS_DATASET,
        },
      );
    }
    return source;
  };

  return {
    key: COMMERCE_ORDERS_DATASET,
    title: "Commerce orders",
    // The commerce vertical's own key (RFC §5), the same one the evidence API gates order rows on: the CSV can never be
    // readable by someone the API refuses the same rows.
    permission: COMMERCE_PERMISSION_KEYS.ORDERS_VIEW,
    pii: "medium",
    maxRows: MAX_ROWS,
    async resolve(_orgId, filters) {
      // Fail before validating anything else: an unwired dataset is a deployment fault, not a bad filter.
      requireSource();
      const reader = readClosedFilters(COMMERCE_ORDERS_DATASET, ["from", "to"], filters);
      // Resolved now and stored resolved: "yesterday" has exactly one meaning at export time (RFC §4).
      const range = resolveRange(reader.instant("from"), reader.instant("to"));
      return {
        dataset: COMMERCE_ORDERS_DATASET,
        filters: {},
        range,
        columns: [...COLUMNS],
        timezone: EXPORT_TIMEZONE,
      };
    },
    async rows(orgId, spec: ReportSpec, limit) {
      const rows = await requireSource().rows({
        orgId,
        from: bound(spec.range.from),
        to: bound(spec.range.to),
        limit,
      });
      return {
        headers: [...HEADERS],
        rows: rows.map((row) => [
          csvValue(row.orderRef),
          formatInstant(row.occurredAt, spec.timezone),
          csvValue(row.paymentRef),
          csvValue(row.paymentStatus),
          csvValue(row.fulfillmentStatus),
          csvValue(row.amountMinor),
          csvValue(row.currency),
          csvValue(row.minorUnitExponent),
          csvValue(row.lineItemCount),
          csvValue(row.detailCompleteness),
          csvValue(row.correlationId),
        ]),
      };
    },
  };
}

/** The stored range is ISO-8601 text; the query needs the instant back. */
function bound(value: string | undefined): Date | null {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed : null;
}
