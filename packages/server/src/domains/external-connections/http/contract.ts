import { z } from "zod";
import { EXTERNAL_CONNECTION_TOKEN_PREFIX } from "../token";
import { EXTERNAL_CONNECTION_STATUSES, type ExternalConnectionWithGrants } from "../types";

/**
 * The HTTP response contract for own-connection management (AR-B3).
 *
 * The service returns Date objects and grant arrays; the wire carries ISO timestamps. One DTO conversion here keeps the
 * route's response validation honest rather than parsing the internal record shape by accident. Every responder in
 * `routes.ts` parses through one of these schemas so the route-contract census sees a validated payload.
 */
export const externalConnectionDtoSchema = z.object({
  id: z.string().uuid(),
  orgId: z.string().min(1),
  userId: z.string().min(1),
  label: z.string().min(1),
  status: z.enum(EXTERNAL_CONNECTION_STATUSES),
  createdBy: z.string().min(1),
  createdAt: z.iso.datetime(),
  expiresAt: z.iso.datetime().nullable(),
  revokedAt: z.iso.datetime().nullable(),
  grants: z.array(z.string()).readonly(),
});

export type ExternalConnectionDto = z.infer<typeof externalConnectionDtoSchema>;

export const externalConnectionCreateResponseSchema = z.object({
  connection: externalConnectionDtoSchema,
  token: z.string().regex(new RegExp(`^${EXTERNAL_CONNECTION_TOKEN_PREFIX}`)),
});

export const externalConnectionResponseSchema = z.object({
  connection: externalConnectionDtoSchema,
});

export const externalConnectionListResponseSchema = z.object({
  connections: z.array(externalConnectionDtoSchema),
});

export function externalConnectionDtoOf(
  connection: ExternalConnectionWithGrants,
): ExternalConnectionDto {
  return {
    id: connection.id,
    orgId: connection.orgId,
    userId: connection.userId,
    label: connection.label,
    status: connection.status,
    createdBy: connection.createdBy,
    createdAt: connection.createdAt.toISOString(),
    expiresAt: connection.expiresAt ? connection.expiresAt.toISOString() : null,
    revokedAt: connection.revokedAt ? connection.revokedAt.toISOString() : null,
    grants: [...connection.grants],
  };
}
