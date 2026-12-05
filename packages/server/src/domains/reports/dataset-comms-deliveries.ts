import { PERMISSIONS } from "@noname/auth";
import { ServiceUnavailableError } from "../../kernel/errors/domain-error";
import { csvValue } from "../../platform/utils/csv";
import type { CommsChannel } from "../notifications/contacts";
import { DELIVERY_STATUSES, type DeliveryStatus } from "../notifications/delivery-state";
import type { DeliveryRowSource } from "../notifications/read-delivery-rows";
import { readClosedFilters, resolveRange } from "./dataset-filters";
import { EXPORT_TIMEZONE, formatInstant, formatOptionalInstant } from "./instant";
import type { ReportDataset } from "./ports";

/**
 * `comms.deliveries` — the delivery + status timeline (RFC-REPORTS-001 §5), behind `analytics:view` as the RFC says.
 *
 * **Closed filters.** `from`/`to` over creation time, `channel` from the comms vocabulary, `status` from the delivery
 * lifecycle. Both closed sets are imported rather than copied: `DELIVERY_STATUSES` is the one place that names a status
 * (`delivery-state.ts` says so itself), and duplicating it here would let a filter accept a status the lifecycle cannot
 * produce.
 *
 * The recipient address is not a column — see `domains/notifications/read-delivery-rows.ts` for why.
 */

export const COMMS_DELIVERIES_DATASET = "comms.deliveries";

/** Orders and deliveries are date-narrowable, which is what makes a 10 000-row bound fair (see `audiences.members`). */
const MAX_ROWS = 10_000;

const COLUMNS = [
  "id",
  "created_at",
  "channel",
  "provider",
  "purpose",
  "status",
  "trigger",
  "template_id",
  "attempt_count",
  "sent_at",
  "queued_at",
] as const;

const HEADERS: readonly string[] = [
  "Delivery",
  "Created at",
  "Channel",
  "Provider",
  "Purpose",
  "Status",
  "Trigger",
  "Template",
  "Attempts",
  "Sent at",
  "Queued at",
];

const CHANNELS: readonly CommsChannel[] = ["email", "sms", "push", "in_app"];

export function createCommsDeliveriesDataset(source: DeliveryRowSource | null): ReportDataset {
  const requireSource = (): DeliveryRowSource => {
    if (!source) {
      throw new ServiceUnavailableError(
        `${COMMS_DELIVERIES_DATASET} is not configured on this deployment`,
        {
          dataset: COMMS_DELIVERIES_DATASET,
        },
      );
    }
    return source;
  };

  return {
    key: COMMS_DELIVERIES_DATASET,
    title: "Comms deliveries",
    permission: PERMISSIONS.ANALYTICS_VIEW,
    pii: "medium",
    maxRows: MAX_ROWS,
    async resolve(_orgId, filters) {
      // Fail before validating anything else: an unwired dataset is a deployment fault, not a bad filter.
      requireSource();
      const reader = readClosedFilters(
        COMMS_DELIVERIES_DATASET,
        ["from", "to", "channel", "status"],
        filters,
      );
      const channel = reader.oneOf("channel", CHANNELS, "the comms channel");
      const status: DeliveryStatus | undefined = reader.oneOf(
        "status",
        DELIVERY_STATUSES,
        "the delivery lifecycle",
      );
      const range = resolveRange(reader.instant("from"), reader.instant("to"));
      return {
        dataset: COMMS_DELIVERIES_DATASET,
        filters: {
          ...(channel ? { channel } : {}),
          ...(status ? { status } : {}),
        },
        range,
        columns: [...COLUMNS],
        timezone: EXPORT_TIMEZONE,
      };
    },
    async rows(orgId, spec, limit) {
      const rows = await requireSource().rows({
        orgId,
        from: bound(spec.range.from),
        to: bound(spec.range.to),
        channel: spec.filters.channel ?? null,
        status: spec.filters.status ?? null,
        limit,
      });
      return {
        headers: [...HEADERS],
        rows: rows.map((row) => [
          csvValue(row.id),
          formatInstant(row.createdAt, spec.timezone),
          csvValue(row.channel),
          csvValue(row.provider),
          csvValue(row.purpose),
          csvValue(row.status),
          csvValue(row.trigger),
          csvValue(row.templateId),
          csvValue(row.attemptCount),
          formatOptionalInstant(row.sentAt, spec.timezone),
          formatOptionalInstant(row.queuedAt, spec.timezone),
        ]),
      };
    },
  };
}

function bound(value: string | undefined): Date | null {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed : null;
}
