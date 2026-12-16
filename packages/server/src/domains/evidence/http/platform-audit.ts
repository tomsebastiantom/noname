import { PERMISSIONS } from "@noname/auth";
import { evidenceAuditPageSchema, platformAuditQuerySchema } from "@noname/contracts";
import { Hono } from "hono";
import {
  type CursorCodec,
  type CursorPosition,
  parsePageQuery,
  parsePageRequest,
} from "../../../kernel/http/pagination";
import { parseWire } from "../../../kernel/http/parsed-response";
import { ok } from "../../../kernel/http/respond";
import { requirePlatformOperator } from "../../auth/http/middleware";
import {
  assertEvidenceCursorPosition,
  PLATFORM_AUDIT_CURSOR_KIND,
  platformAuditFingerprint,
  evidenceCursorCodec,
  type EvidencePageRequest,
} from "../pagination";
import type { EvidenceService } from "../ports";

/**
 * Platform audit stream — roadmap step 7.
 *
 * Tenant audit answers "what happened to my store". This answers "what did the operator do across tenants", which
 * is the question an SOC 2 auditor asks about a wave. It is platform-only in three independent ways: the platform
 * org, the `platform_operator` role, and `PLATFORM_AUDIT_READ` (which no tenant role may hold).
 */
export function createPlatformAuditRoutes(
  evidence: EvidenceService,
  options: { cursorCodec?: CursorCodec } = {},
) {
  const routes = new Hono();

  routes.get("/", async (c) => {
    const operator = await requirePlatformOperator(c);
    if (operator instanceof Response) return operator;
    if (!operator.permissions.includes(PERMISSIONS.PLATFORM_AUDIT_READ)) {
      return c.json({ error: "Forbidden" }, 403);
    }

    const parsed = platformAuditQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
      if (
        parsed.error.issues.some((issue) => issue.path[0] === "limit" || issue.path[0] === "cursor")
      ) {
        parsePageQuery(c, { defaultLimit: 50, maxLimit: 100 });
      }
      return c.json({ error: "Invalid query", details: parsed.error.flatten() }, 400);
    }
    const { format, limit: parsedLimit, ...filters } = parsed.data;

    const filter = {
      ...(filters.orgId ? { orgId: filters.orgId } : {}),
      ...(filters.action ? { action: filters.action } : {}),
      ...(filters.actorType ? { actorType: filters.actorType } : {}),
      ...(filters.actorId ? { actorId: filters.actorId } : {}),
      ...(filters.subjectType ? { subjectType: filters.subjectType } : {}),
      ...(filters.subjectId ? { subjectId: filters.subjectId } : {}),
      ...(filters.from ? { from: filters.from } : {}),
      ...(filters.to ? { to: filters.to } : {}),
    };
    let pageRequest: EvidencePageRequest = { limit: parsedLimit, position: null };
    if (parsed.data.cursor !== undefined) {
      const request = parsePageRequest<CursorPosition>(c, {
        codec: options.cursorCodec ?? evidenceCursorCodec(),
        kind: PLATFORM_AUDIT_CURSOR_KIND,
        fingerprint: platformAuditFingerprint(filter),
        defaultLimit: 50,
        maxLimit: 100,
      });
      pageRequest = {
        limit: request.limit,
        position:
          request.position === null ? null : assertEvidenceCursorPosition(request.position),
      };
    }
    const page = await evidence.listAuditAcrossPage(filter, pageRequest);

    if (format !== "ndjson") {
      return ok(c, parseWire(evidenceAuditPageSchema, page, "platform audit"));
    }

    // NDJSON: one JSON object per line, which is what SIEM ingestion and `jq -c` expect. Nothing else may be
    // written to the body — a trailing summary would corrupt the stream. It exports one cursor page (the
    // hard bound is the endpoint's max limit); the next page is carried by the `x-next-cursor` header.
    const body = page.items.map((event) => JSON.stringify(event)).join("\n");
    return c.body(page.items.length > 0 ? `${body}\n` : "", 200, {
      "content-type": "application/x-ndjson; charset=utf-8",
      "content-disposition": `attachment; filename="platform-audit-${new Date().toISOString().slice(0, 10)}.ndjson"`,
      ...(page.nextCursor ? { "x-next-cursor": page.nextCursor } : {}),
    });
  });

  return routes;
}
