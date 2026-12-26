import { z } from "zod";
import { cursorPageSchema, pageQueryFields } from "./pagination";

/**
 * Evidence and audit wire contracts (RFC-API-PAGINATION).
 *
 * The record/link lists are cursor pages ordered `recordedAt DESC, id DESC`; audit pages are ordered by the
 * event's occurrence time (`occurredAt DESC, id DESC`) so a late-written row cannot invert lifecycle order.
 * Permission-derived row visibility
 * stays a server rule: a cursor is a position only and never grants access to a protected row.
 */
export const evidenceRecordSchema = z.object({
  id: z.string(),
  orgId: z.string(),
  type: z.string(),
  schemaVersion: z.number().int(),
  subjectType: z.string(),
  subjectId: z.string(),
  data: z.record(z.string(), z.unknown()),
  source: z.string(),
  occurredAt: z.string(),
  recordedAt: z.string(),
  correlationId: z.string().nullable(),
  causationId: z.string().nullable(),
  idempotencyKey: z.string().nullable(),
  integrityHash: z.string().nullable(),
});

export const evidenceLinkSchema = z.object({
  id: z.string(),
  orgId: z.string(),
  fromId: z.string(),
  toId: z.string(),
  relation: z.string(),
  metadata: z.record(z.string(), z.unknown()),
  createdAt: z.string(),
});

export const evidenceAuditEventSchema = z.object({
  id: z.string(),
  orgId: z.string(),
  sequence: z.number().int().nullable(),
  prevHash: z.string().nullable(),
  hash: z.string().nullable(),
  action: z.string(),
  actorType: z.enum(["user", "service", "provider", "system"]),
  actorId: z.string().nullable(),
  subjectType: z.string(),
  subjectId: z.string(),
  reason: z.string().nullable(),
  metadata: z.record(z.string(), z.unknown()),
  occurredAt: z.string(),
  correlationId: z.string().nullable(),
  idempotencyKey: z.string().nullable(),
  recordedAt: z.string(),
});

export const evidenceRecordsPageSchema = cursorPageSchema(evidenceRecordSchema);
export const evidenceAuditPageSchema = cursorPageSchema(evidenceAuditEventSchema);
/** One cursor page of a record's links, newest first (`createdAt DESC, id DESC`). */
export const evidenceLinksPageSchema = cursorPageSchema(evidenceLinkSchema);

export type EvidenceRecordDto = z.infer<typeof evidenceRecordSchema>;
export type EvidenceLinkDto = z.infer<typeof evidenceLinkSchema>;
export type EvidenceAuditEventDto = z.infer<typeof evidenceAuditEventSchema>;

export const evidenceRecordListQuerySchema = z.strictObject({
  type: z.string().trim().min(1).optional(),
  subjectType: z.string().trim().min(1).optional(),
  subjectId: z.string().trim().min(1).optional(),
  correlationId: z.string().trim().min(1).optional(),
  ...pageQueryFields({ defaultLimit: 50, maxLimit: 100 }),
});

export const evidenceAuditListQuerySchema = z.strictObject({
  subjectType: z.string().trim().min(1).optional(),
  subjectId: z.string().trim().min(1).optional(),
  ...pageQueryFields({ defaultLimit: 50, maxLimit: 100 }),
});

/** The record-links query: the standard `limit`/`cursor` fields only. Strict: `offset` is refused. */
export const evidenceLinkListQuerySchema = z.strictObject({
  ...pageQueryFields({ defaultLimit: 50, maxLimit: 100 }),
});

export const platformAuditQuerySchema = z.strictObject({
  orgId: z.string().trim().min(1).optional(),
  action: z.string().trim().min(1).optional(),
  actorType: z.enum(["user", "service", "provider", "system"]).optional(),
  actorId: z.string().trim().min(1).optional(),
  subjectType: z.string().trim().min(1).optional(),
  subjectId: z.string().trim().min(1).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  format: z.enum(["json", "ndjson"]).optional(),
  ...pageQueryFields({ defaultLimit: 50, maxLimit: 100 }),
});
