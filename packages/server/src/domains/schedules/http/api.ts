import { PERMISSIONS, type PermissionKey } from "@noname/auth";
import { scheduleListQuerySchema, scheduleRouteTable, scheduleRunsQuerySchema } from "@noname/contracts";
import type { Context } from "hono";
import { Hono } from "hono";
import { z } from "zod";
import { ValidationError } from "../../../kernel/errors/domain-error";
import {
  type CursorCodec,
  parsePageQuery,
  parsePageRequest,
} from "../../../kernel/http/pagination";
import { parseWire } from "../../../kernel/http/parsed-response";
import { ok } from "../../../kernel/http/respond";
import { requirePlatformOperator } from "../../auth/http/middleware";
import {
  assertScheduleListCursorPosition,
  assertScheduleRunCursorPosition,
  lazySchedulesCursorCodec,
  SCHEDULE_LIST_CURSOR_KIND,
  SCHEDULE_RUNS_CURSOR_KIND,
  type ScheduleListCursorPosition,
  type ScheduleRunCursorPosition,
  scheduleListFingerprint,
  scheduleRunsFingerprint,
} from "../pagination";
import type { ScheduleService } from "../service";

/**
 * Schedules — instances of definitions that live in code.
 *
 * Creating a schedule is allowed here; creating a *capability* is not. The definition is validated against
 * `SCHEDULE_DEFINITIONS`, so a schedule can only ever point at behaviour someone wrote and reviewed.
 */
export function createScheduleRoutes(
  schedules: ScheduleService,
  options: { cursorCodec?: CursorCodec } = {},
) {
  const routes = new Hono();
  const cursorCodec = options.cursorCodec ?? lazySchedulesCursorCodec();

  const guard = async (c: Context, permission: PermissionKey) => {
    const operator = await requirePlatformOperator(c);
    if (operator instanceof Response) return operator;
    if (!operator.permissions.includes(permission)) return c.json({ error: "Forbidden" }, 403);
    return operator;
  };

  routes.get("/", async (c) => {
    const operator = await guard(c, PERMISSIONS.PLATFORM_AUDIT_READ);
    if (operator instanceof Response) return operator;
    const parsed = scheduleListQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
      if (
        parsed.error.issues.some((issue) => issue.path[0] === "limit" || issue.path[0] === "cursor")
      ) {
        parsePageQuery(c, { defaultLimit: 50, maxLimit: 200 });
      }
      const issue = parsed.error.issues[0];
      throw new ValidationError(
        issue?.path.join(".") || "query",
        issue?.message ?? "invalid schedule list query",
      );
    }
    const request = parsePageRequest<ScheduleListCursorPosition>(c, {
      codec: cursorCodec,
      kind: SCHEDULE_LIST_CURSOR_KIND,
      fingerprint: scheduleListFingerprint(),
      defaultLimit: 50,
      maxLimit: 200,
    });
    const decoded =
      request.position === null ? null : assertScheduleListCursorPosition(request.position);
    const page = await schedules.list({
      limit: request.limit,
      position: decoded ? { createdAt: decoded[0], id: decoded[1] } : null,
    });
    return ok(c, parseWire(scheduleRouteTable.list.response, page, "schedules"));
  });

  routes.post("/", async (c) => {
    const operator = await guard(c, PERMISSIONS.RELEASES_PLATFORM_WRITE);
    if (operator instanceof Response) return operator;
    const parsed = z
      .object({
        definition: z.string().min(1),
        pattern: z.string().min(1),
        label: z.string().max(80).optional(),
      })
      .safeParse(await c.req.json().catch(() => null));
    if (!parsed.success)
      return c.json({ error: "Invalid schedule", details: parsed.error.flatten() }, 400);

    const created = await schedules.create({ ...parsed.data, actorId: operator.userId });
    return ok(c, parseWire(scheduleRouteTable.create.response, created, "schedule"));
  });

  routes.delete("/:id", async (c) => {
    const operator = await guard(c, PERMISSIONS.RELEASES_PLATFORM_WRITE);
    if (operator instanceof Response) return operator;
    await schedules.remove(c.req.param("id"), operator.userId);
    return ok(
      c,
      parseWire(scheduleRouteTable.remove.response, { deleted: true }, "schedule deletion"),
    );
  });

  routes.get("/:id/runs", async (c) => {
    const operator = await guard(c, PERMISSIONS.PLATFORM_AUDIT_READ);
    if (operator instanceof Response) return operator;
    const parsed = scheduleRunsQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
      if (
        parsed.error.issues.some((issue) => issue.path[0] === "limit" || issue.path[0] === "cursor")
      ) {
        parsePageQuery(c, { defaultLimit: 50, maxLimit: 200 });
      }
      const issue = parsed.error.issues[0];
      throw new ValidationError(
        issue?.path.join(".") || "query",
        issue?.message ?? "invalid schedule runs query",
      );
    }
    const id = c.req.param("id");
    const request = parsePageRequest<ScheduleRunCursorPosition>(c, {
      codec: cursorCodec,
      kind: SCHEDULE_RUNS_CURSOR_KIND,
      fingerprint: scheduleRunsFingerprint(id),
      defaultLimit: 50,
      maxLimit: 200,
    });
    const decoded =
      request.position === null ? null : assertScheduleRunCursorPosition(request.position);
    const page = await schedules.runs(id, {
      limit: request.limit,
      position: decoded ? { startedAt: decoded[0], id: decoded[1] } : null,
    });
    return ok(
      c,
      parseWire(scheduleRouteTable.runs.response, page, "schedule runs"),
    );
  });

  routes.post("/:id/run", async (c) => {
    const operator = await guard(c, PERMISSIONS.RELEASES_PLATFORM_WRITE);
    if (operator instanceof Response) return operator;
    return ok(
      c,
      parseWire(
        scheduleRouteTable.run.response,
        await schedules.execute(c.req.param("id")),
        "schedule run",
      ),
    );
  });

  for (const [action, paused] of [
    ["pause", true],
    ["resume", false],
  ] as const) {
    routes.post(`/:id/${action}`, async (c) => {
      const operator = await guard(c, PERMISSIONS.RELEASES_PLATFORM_WRITE);
      if (operator instanceof Response) return operator;
      await schedules.setPaused(c.req.param("id"), paused, operator.userId);
      return ok(
        c,
        // Pause and resume share one response shape; the table names both paths, the schema is the same object.
        parseWire(
          scheduleRouteTable.pause.response,
          { paused },
          paused ? "schedule pause" : "schedule resume",
        ),
      );
    });
  }

  routes.put("/:id/pattern", async (c) => {
    const operator = await guard(c, PERMISSIONS.RELEASES_PLATFORM_WRITE);
    if (operator instanceof Response) return operator;
    const parsed = z
      .object({ pattern: z.string().min(1) })
      .safeParse(await c.req.json().catch(() => null));
    if (!parsed.success)
      return c.json({ error: "Invalid pattern", details: parsed.error.flatten() }, 400);
    await schedules.setPattern(c.req.param("id"), parsed.data.pattern, operator.userId);
    return ok(
      c,
      parseWire(
        scheduleRouteTable.pattern.response,
        { pattern: parsed.data.pattern },
        "schedule pattern",
      ),
    );
  });

  routes.put("/:id/dry-run", async (c) => {
    const operator = await guard(c, PERMISSIONS.RELEASES_PLATFORM_WRITE);
    if (operator instanceof Response) return operator;
    const parsed = z
      .object({ dryRun: z.boolean() })
      .safeParse(await c.req.json().catch(() => null));
    if (!parsed.success)
      return c.json({ error: "Invalid body", details: parsed.error.flatten() }, 400);
    await schedules.setDryRun(c.req.param("id"), parsed.data.dryRun, operator.userId);
    return ok(
      c,
      parseWire(
        scheduleRouteTable.dryRun.response,
        { dryRun: parsed.data.dryRun },
        "schedule dry run",
      ),
    );
  });

  return routes;
}
