import { and, desc, eq, gte, inArray, lt } from "drizzle-orm";
import type { Database } from "../../drizzle";
import { evidenceRecords } from "../evidence/schema";

/**
 * The `commerce.orders` read port (RFC-REPORTS-001 §5: "evidence records + order projection").
 *
 * **Why this file exists instead of a method on a commerce service.** There is no server-side commerce domain: the
 * vertical's projection (`@noname/verticals/commerce/order-projection.ts`) *writes* order evidence, and the read side is
 * the evidence table. A report needs one row per paid order with its current fulfilment state, which is a keyset-paged
 * query over `evidence_records` — and the evidence service cannot serve it: `listRecords` has no time bound and returns
 * newest-first pages, so a date-ranged export through it would either page the whole table or silently stop early.
 *
 * **Why the filters are pushed into SQL.** The dataset cap is a *row* bound; a filter applied after the bound returns a
 * complete-looking file with a missing tail whenever the newest N rows do not match. Every filter this port accepts is a
 * predicate in the query (`from`, `to`), which is what makes the cap safe to apply.
 *
 * New file only: nothing in `domains/commerce` existed before (the vertical lives in `packages/verticals`), so this adds a
 * read port beside the data it names rather than editing another domain's service.
 */

/** One paid order, projected from its `commerce.order.created` record plus any later fulfilment operation. */
export interface OrderRow {
  orderRef: string;
  /** The order record's own time — the axis the range filter and the file's ordering use. */
  occurredAt: Date;
  paymentRef: string;
  paymentStatus: string;
  fulfillmentStatus: string;
  /** Money stays a value object: minor units + currency + exponent, never a float derived at read time. */
  amountMinor: number | null;
  currency: string;
  minorUnitExponent: number | null;
  lineItemCount: number | null;
  detailCompleteness: string;
  aggregateInstanceId: string;
  correlationId: string;
}

export interface OrderRowsQuery {
  orgId: string;
  /** Inclusive lower bound on the order record's `occurredAt`. */
  from: Date | null;
  /** Exclusive upper bound. */
  to: Date | null;
  limit: number;
}

export interface OrderRowSource {
  /**
   * Orders matching the window, newest first, at most `limit` rows.
   *
   * A caller that needs `maxRows + 1` to tell "exactly the cap" from "over it" passes it as `limit` — the same contract
   * as every other dataset source.
   */
  rows(query: OrderRowsQuery): Promise<OrderRow[]>;
}

export const ORDER_CREATED_TYPE = "commerce.order.created";
export const ORDER_OPERATION_TYPES = [
  "commerce.order.fulfilled",
  "commerce.order.cancelled",
] as const;

interface EvidenceRow {
  id: string;
  subjectId: string;
  type: string;
  data: Record<string, unknown>;
  occurredAt: Date;
  recordedAt: Date;
  correlationId: string | null;
}

/**
 * Fold order evidence into one row per order.
 *
 * Pure and exported so the shape is testable without a database: the query below is the boring half, this is the half
 * where "which state is the order in now" is decided. The **latest** operation wins by `occurredAt`, ties broken by
 * `recordedAt` — a provider callback can arrive late, and the stored record order is the only tiebreaker that reflects
 * what we actually recorded (the same rule the projection itself learned under VER-08).
 */
export function assembleOrderRows(
  created: readonly EvidenceRow[],
  operations: readonly EvidenceRow[],
): OrderRow[] {
  const latest = new Map<string, EvidenceRow>();
  for (const operation of operations) {
    const current = latest.get(operation.subjectId);
    if (!current || isLater(operation, current)) latest.set(operation.subjectId, operation);
  }

  return created.map((record) => {
    const data = record.data;
    const operation = latest.get(record.subjectId);
    return {
      orderRef: text(data.orderRef) ?? record.subjectId,
      occurredAt: record.occurredAt,
      paymentRef: text(data.paymentRef) ?? "",
      paymentStatus: text(data.paymentStatus) ?? "",
      // The created record says `unfulfilled`; a later operation is the truth, and `cancelled` beats `fulfilled`
      // because the projection writes those two as separate record types and a cancelled order is never fulfilled.
      fulfillmentStatus: operation
        ? operation.type === "commerce.order.cancelled"
          ? "cancelled"
          : "fulfilled"
        : (text(data.fulfillmentStatus) ?? ""),
      amountMinor: integer(data.amountMinor),
      currency: text(data.currency) ?? "",
      minorUnitExponent: integer(data.minorUnitExponent),
      lineItemCount: Array.isArray(data.lineItems) ? data.lineItems.length : null,
      detailCompleteness: text(data.detailCompleteness) ?? "",
      aggregateInstanceId: text(data.aggregateInstanceId) ?? "",
      correlationId: record.correlationId ?? "",
    };
  });
}

function isLater(candidate: EvidenceRow, current: EvidenceRow): boolean {
  const byOccurred = candidate.occurredAt.getTime() - current.occurredAt.getTime();
  if (byOccurred !== 0) return byOccurred > 0;
  const byRecorded = candidate.recordedAt.getTime() - current.recordedAt.getTime();
  return byRecorded > 0;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function integer(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) ? value : null;
}

export function createPostgresOrderRowSource(db: Database): OrderRowSource {
  return {
    async rows({ orgId, from, to, limit }) {
      // The bound is the caller's: the export service asks for the dataset cap + 1, which is what distinguishes "exactly
      // the cap" from "over it". A clamp here would duplicate that number and, on the day a cap is raised above it,
      // silently return fewer rows than the caller asked for — the truncation the cap is meant to make impossible.
      const bounded = Math.max(Math.floor(limit), 0);
      const window = [
        eq(evidenceRecords.orgId, orgId),
        eq(evidenceRecords.type, ORDER_CREATED_TYPE),
      ];
      if (from) window.push(gte(evidenceRecords.occurredAt, from));
      if (to) window.push(lt(evidenceRecords.occurredAt, to));

      const created = await db
        .select({
          id: evidenceRecords.id,
          subjectId: evidenceRecords.subjectId,
          type: evidenceRecords.type,
          data: evidenceRecords.data,
          occurredAt: evidenceRecords.occurredAt,
          recordedAt: evidenceRecords.recordedAt,
          correlationId: evidenceRecords.correlationId,
        })
        .from(evidenceRecords)
        .where(and(...window))
        .orderBy(desc(evidenceRecords.occurredAt), desc(evidenceRecords.id))
        .limit(bounded);

      if (created.length === 0) return [];

      // One extra query for the whole page, not one per order: the subject list is bounded by the cap (≤ 25 001 ids,
      // well inside PostgreSQL's 65 535 bind-parameter limit), and the second index on (org_id, subject_type, subject_id)
      // is what makes the lookup cheap.
      const subjectIds = [...new Set(created.map((row) => row.subjectId))];
      const operations = await db
        .select({
          id: evidenceRecords.id,
          subjectId: evidenceRecords.subjectId,
          type: evidenceRecords.type,
          data: evidenceRecords.data,
          occurredAt: evidenceRecords.occurredAt,
          recordedAt: evidenceRecords.recordedAt,
          correlationId: evidenceRecords.correlationId,
        })
        .from(evidenceRecords)
        .where(
          and(
            eq(evidenceRecords.orgId, orgId),
            inArray(evidenceRecords.type, [...ORDER_OPERATION_TYPES]),
            inArray(evidenceRecords.subjectId, subjectIds),
          ),
        )
        .orderBy(desc(evidenceRecords.occurredAt), desc(evidenceRecords.id));

      return assembleOrderRows(created, operations);
    },
  };
}
