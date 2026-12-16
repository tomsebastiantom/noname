import type { PermissionName } from "@noname/auth";
import {
  evidenceAuditListQuerySchema,
  evidenceAuditPageSchema,
  evidenceLinkListQuerySchema,
  evidenceLinksPageSchema,
  evidenceRecordListQuerySchema,
  evidenceRecordsPageSchema,
} from "@noname/contracts";
import type { Context } from "hono";
import { Hono } from "hono";
import { z } from "zod";
import { ValidationError } from "../../../kernel/errors/domain-error";
import {
  type CursorCodec,
  type CursorPosition,
  parsePageQuery,
  parsePageRequest,
} from "../../../kernel/http/pagination";
import { parseWire } from "../../../kernel/http/parsed-response";
import { error, ok } from "../../../kernel/http/respond";
import { getOrgId } from "../../../platform/org";
import { requireActorPermission, requirePermission } from "../../auth/http/middleware";
import {
  EVIDENCE_AUDIT_CURSOR_KIND,
  EVIDENCE_LINKS_CURSOR_KIND,
  EVIDENCE_RECORDS_CURSOR_KIND,
  type EvidencePageRequest,
  evidenceAuditFingerprint,
  evidenceCursorCodec,
  evidenceLinksFingerprint,
  evidenceRecordsFingerprint,
  assertEvidenceCursorPosition,
} from "../pagination";
import type { EvidenceService } from "../ports";

export type EvidenceRouteOptions = {
  permission?: PermissionName;
  /** Permission required for `/audit` specifically (records keep their own mapping). */
  auditPermission?: PermissionName;
  recordType?: string;
  subjectType?: string;
  permissionsByRecordType?: Record<string, PermissionName>;
  permissionsBySubjectType?: Record<string, PermissionName>;
  /** Shared opaque cursor codec; absent resolves the env-configured codec lazily. */
  cursorCodec?: CursorCodec;
};

export function createEvidenceRoutes(service: EvidenceService, options: EvidenceRouteOptions = {}) {
  const routes = new Hono();

  // Writers use the server-side EvidenceService port. No browser-facing write route exists:
  // domain extensions must validate their own payloads and preserve business invariants.
  routes.get("/records", async (c) => {
    const orgId = await requireEvidenceAccess(c, options);
    if (orgId instanceof Response) return orgId;
    const parsed = evidenceRecordListQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
      if (
        parsed.error.issues.some((issue) => issue.path[0] === "limit" || issue.path[0] === "cursor")
      ) {
        parsePageQuery(c, { defaultLimit: 50, maxLimit: 100 });
      }
      const issue = parsed.error.issues[0];
      throw new ValidationError(
        issue?.path.join(".") || "evidence records query",
        issue?.message ?? "Invalid evidence records query",
      );
    }
    const type = options.recordType ?? parsed.data.type;
    const subjectType = options.subjectType ?? parsed.data.subjectType;
    const specificPermission =
      (type ? options.permissionsByRecordType?.[type] : undefined) ??
      (subjectType ? options.permissionsBySubjectType?.[subjectType] : undefined);
    if (specificPermission) {
      const denied = await requirePermission(c, specificPermission);
      if (denied instanceof Response) return denied;
    }
    const permissionCache = new Map<PermissionName, boolean>();
    const excludeTypes: string[] = [];
    for (const [recordType, permission] of Object.entries(options.permissionsByRecordType ?? {})) {
      if (!(await hasEvidencePermission(c, permission, permissionCache))) excludeTypes.push(recordType);
    }
    const excludeSubjectTypes: string[] = [];
    for (const [entryType, permission] of Object.entries(options.permissionsBySubjectType ?? {})) {
      if (!(await hasEvidencePermission(c, permission, permissionCache))) {
        excludeSubjectTypes.push(entryType);
      }
    }
    let pageRequest: EvidencePageRequest = { limit: parsed.data.limit, position: null };
    if (parsed.data.cursor !== undefined) {
      const request = parsePageRequest<CursorPosition>(c, {
        codec: options.cursorCodec ?? evidenceCursorCodec(),
        kind: EVIDENCE_RECORDS_CURSOR_KIND,
        fingerprint: evidenceRecordsFingerprint({
          ...(type ? { type } : {}),
          ...(subjectType ? { subjectType } : {}),
          ...(parsed.data.subjectId ? { subjectId: parsed.data.subjectId } : {}),
          ...(parsed.data.correlationId ? { correlationId: parsed.data.correlationId } : {}),
        }),
        defaultLimit: 50,
        maxLimit: 100,
      });
      pageRequest = {
        limit: request.limit,
        position:
          request.position === null ? null : assertEvidenceCursorPosition(request.position),
      };
    }
    const page = await service.listRecordsPage(
      {
        orgId,
        ...(type ? { type } : {}),
        ...(subjectType ? { subjectType } : {}),
        ...(parsed.data.subjectId ? { subjectId: parsed.data.subjectId } : {}),
        ...(parsed.data.correlationId ? { correlationId: parsed.data.correlationId } : {}),
        excludeTypes,
        excludeSubjectTypes,
      },
      pageRequest,
    );
    return ok(c, parseWire(evidenceRecordsPageSchema, page, "evidence records"));
  });

  routes.get("/links/:recordId", async (c) => {
    const orgId = await requireEvidenceAccess(c, options);
    if (orgId instanceof Response) return orgId;
    const recordId = c.req.param("recordId");
    if (!z.string().uuid().safeParse(recordId).success) return error(c, "invalid record id", 400);
    const record = await service.findRecord(orgId, recordId);
    if (record) {
      const permission =
        options.permissionsByRecordType?.[record.type] ??
        options.permissionsBySubjectType?.[record.subjectType];
      if (permission) {
        const denied = await requirePermission(c, permission);
        if (denied instanceof Response) return denied;
      }
    }
    const parsed = evidenceLinkListQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
      if (
        parsed.error.issues.some((issue) => issue.path[0] === "limit" || issue.path[0] === "cursor")
      ) {
        parsePageQuery(c, { defaultLimit: 50, maxLimit: 100 });
      }
      const issue = parsed.error.issues[0];
      throw new ValidationError(
        issue?.path.join(".") || "evidence links query",
        issue?.message ?? "Invalid evidence links query",
      );
    }
    // Permission-derived endpoint exclusions are store predicates: a protected endpoint hides its
    // links before the page boundary, so a page is never short because rows were dropped in memory.
    const permissionCache = new Map<PermissionName, boolean>();
    const excludeRecordTypes: string[] = [];
    for (const [recordType, permission] of Object.entries(options.permissionsByRecordType ?? {})) {
      if (!(await hasEvidencePermission(c, permission, permissionCache))) {
        excludeRecordTypes.push(recordType);
      }
    }
    const excludeSubjectTypes: string[] = [];
    for (const [entryType, permission] of Object.entries(options.permissionsBySubjectType ?? {})) {
      if (!(await hasEvidencePermission(c, permission, permissionCache))) {
        excludeSubjectTypes.push(entryType);
      }
    }
    let pageRequest: EvidencePageRequest = { limit: parsed.data.limit, position: null };
    if (parsed.data.cursor !== undefined) {
      const request = parsePageRequest<CursorPosition>(c, {
        codec: options.cursorCodec ?? evidenceCursorCodec(),
        kind: EVIDENCE_LINKS_CURSOR_KIND,
        fingerprint: evidenceLinksFingerprint(recordId),
        defaultLimit: 50,
        maxLimit: 100,
      });
      pageRequest = {
        limit: request.limit,
        position:
          request.position === null ? null : assertEvidenceCursorPosition(request.position),
      };
    }
    const page = await service.listLinksPage(
      orgId,
      recordId,
      { excludeRecordTypes, excludeSubjectTypes },
      pageRequest,
    );
    return ok(c, parseWire(evidenceLinksPageSchema, page, "evidence links"));
  });

  routes.get("/audit", async (c) => {
    const orgId = await requireEvidenceAccess(c, options);
    if (orgId instanceof Response) return orgId;
    if (options.auditPermission) {
      const denied = await requireActorPermission(c, options.auditPermission);
      if (denied instanceof Response) return denied;
    }
    const parsed = evidenceAuditListQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
      if (
        parsed.error.issues.some((issue) => issue.path[0] === "limit" || issue.path[0] === "cursor")
      ) {
        parsePageQuery(c, { defaultLimit: 50, maxLimit: 100 });
      }
      const issue = parsed.error.issues[0];
      throw new ValidationError(
        issue?.path.join(".") || "evidence audit query",
        issue?.message ?? "Invalid evidence audit query",
      );
    }
    const subjectType = options.subjectType ?? parsed.data.subjectType;
    const specificPermission = subjectType
      ? options.permissionsBySubjectType?.[subjectType]
      : undefined;
    if (specificPermission) {
      const denied = await requirePermission(c, specificPermission);
      if (denied instanceof Response) return denied;
    }
    const permissionCache = new Map<PermissionName, boolean>();
    const excludeSubjectTypes: string[] = [];
    for (const [entryType, permission] of Object.entries(options.permissionsBySubjectType ?? {})) {
      if (!(await hasEvidencePermission(c, permission, permissionCache))) {
        excludeSubjectTypes.push(entryType);
      }
    }
    let pageRequest: EvidencePageRequest = { limit: parsed.data.limit, position: null };
    if (parsed.data.cursor !== undefined) {
      const request = parsePageRequest<CursorPosition>(c, {
        codec: options.cursorCodec ?? evidenceCursorCodec(),
        kind: EVIDENCE_AUDIT_CURSOR_KIND,
        fingerprint: evidenceAuditFingerprint({
          ...(subjectType ? { subjectType } : {}),
          ...(parsed.data.subjectId ? { subjectId: parsed.data.subjectId } : {}),
        }),
        defaultLimit: 50,
        maxLimit: 100,
      });
      pageRequest = {
        limit: request.limit,
        position:
          request.position === null ? null : assertEvidenceCursorPosition(request.position),
      };
    }
    const page = await service.listAuditPage(
      orgId,
      {
        ...(subjectType ? { subjectType } : {}),
        ...(parsed.data.subjectId ? { subjectId: parsed.data.subjectId } : {}),
        excludeSubjectTypes,
      },
      pageRequest,
    );
    return ok(c, parseWire(evidenceAuditPageSchema, page, "evidence audit"));
  });

  return routes;
}

async function hasEvidencePermission(
  c: Context,
  permission: PermissionName,
  cache: Map<PermissionName, boolean>,
): Promise<boolean> {
  const cached = cache.get(permission);
  if (cached !== undefined) return cached;
  const result = await requireActorPermission(c, permission);
  const allowed = !(result instanceof Response);
  cache.set(permission, allowed);
  return allowed;
}

async function requireEvidenceAccess(
  c: Context,
  options: EvidenceRouteOptions,
): Promise<string | Response> {
  if (options.permission) {
    const auth = await requirePermission(c, options.permission);
    if (auth instanceof Response) return auth;
  }
  const orgId = getOrgId(c);
  return orgId || error(c, "org id required", 400);
}
