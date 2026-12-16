import { PERMISSIONS } from "@noname/auth";
import {
  releaseChannelListQuerySchema,
  releaseEnvironmentListQuerySchema,
  releaseListQuerySchema,
  releaseRouteTable,
} from "@noname/contracts";
import { type Context, Hono } from "hono";
import { z } from "zod";
import { ConflictError, ValidationError } from "../../../kernel/errors/domain-error";
import {
  type CursorCodec,
  type CursorPosition,
  parsePageQuery,
  parsePageRequest,
} from "../../../kernel/http/pagination";
import { parseWire } from "../../../kernel/http/parsed-response";
import { created, ok } from "../../../kernel/http/respond";
import { getOrgId, getUserId } from "../../../platform/org";
import { noteSwallowed } from "../../../platform/swallowed";
import {
  denyUnless,
  requireActorPermission,
  requirePlatformOperator,
} from "../../auth/http/middleware";
import type { DifferentialEvidence } from "../differential";
import type { ReleaseGateService } from "../gate-service";
import { assertMigrationsPromotable } from "../migration-policy";
import {
  assertReleaseChannelCursorPosition,
  assertReleaseCursorPosition,
  assertReleaseEnvironmentCursorPosition,
  RELEASE_CHANNELS_CURSOR_KIND,
  RELEASE_ENVIRONMENTS_CURSOR_KIND,
  RELEASES_CURSOR_KIND,
  releaseChannelListFingerprint,
  releaseCursorCodec,
  releaseEnvironmentListFingerprint,
  releaseListFingerprint,
} from "../pagination";
import type {
  ChannelService,
  EnvironmentService,
  ReleaseArtifactKind,
  ReleaseDTO,
  ReleasePointerService,
  ReleaseRetention,
  ReleaseService,
} from "../ports";

/**
 * The request body as JSON, with an **absent** body reading as `{}` so the schema's defaults still apply.
 *
 * `c.req.json()` rejects for both "no body" and "not JSON", and collapsing the two into one answer regressed two
 * routes that legitimately run on defaults (`activate` → `production`, `prune` → `keep: 3`). They are different
 * events: no body is a caller using the defaults, a broken body is a bug worth a 400 — and worth a metric, so the
 * handler is reported rather than swallowed (SRV-C-05: a `catch` that reports nothing turns a failure into silence).
 */
async function readJsonBody(c: Context): Promise<unknown> {
  // `text()` already answers "" for an absent body; a *thrown* read is a broken request, not an empty one, so it is
  // not caught here — a route that silently defaulted on an unreadable body would act on input nobody sent.
  const text = (await c.req.text()).trim();
  if (!text) return {};
  try {
    return JSON.parse(text) as unknown;
  } catch (cause) {
    noteSwallowed("release.http-body", cause);
    // Not JSON: hand the schema a value it must reject, so the route answers 400 rather than defaulting.
    return null;
  }
}

const ARTIFACT_KINDS = [
  "client_bundle",
  "server_image",
  "worker_image",
  "migration_set",
  "config",
] as const satisfies readonly ReleaseArtifactKind[];

const artifactSchema = z.object({
  kind: z.enum(ARTIFACT_KINDS),
  ref: z.string().min(1),
  digest: z.string().min(8),
});

const createReleaseSchema = z.object({
  platformVersion: z.string().min(1),
  checksVersion: z.string().min(1),
  artifacts: z.array(artifactSchema).min(1),
});

const activateSchema = z.object({
  environment: z.string().min(1).default("production"),
});

const pruneSchema = z.object({
  keep: z.number().int().min(1).max(50).default(3),
});

const rolloutSchema = z.object({
  orgIds: z.array(z.string().min(1)).min(1).max(100),
  dryRun: z.boolean().optional().default(true),
});

/**
 * A gate evaluation request. It names a control release; it does **not** carry results or a verdict.
 *
 * `pass` is derived from results the server already has (RFC §5 rule 4: "No caller may supply a verdict"), so the
 * only caller-supplied inputs here are which release to compare against and whether to record the decision.
 */
const gateSchema = z.object({
  controlReleaseId: z.string().min(1).optional(),
  dryRun: z.boolean().optional().default(false),
});

const channelActivateSchema = z.object({
  releaseId: z.string().min(1),
});

const channelAssignSchema = z.object({
  channel: z.string().min(1),
});

/**
 * Release endpoints are thin on purpose: validation lives in the service, the record is immutable, and the
 * only mutations are `building → ready` and the environment selector (D15).
 */
export function createReleaseRoutes(
  service: ReleaseService,
  environments: EnvironmentService,
  channels: ChannelService,
  pointer: ReleasePointerService,
  retention: ReleaseRetention,
  gate: ReleaseGateService,
  options: {
    cursorCodec?: CursorCodec;
    selectability?: (orgId: string) => Promise<
      | { selectable: true }
      | {
          selectable: false;
          reason:
            | "unknown_tenant"
            | "tenant_suspended"
            | "tenant_offboarding"
            | "tenant_excluded"
            | "tenant_not_ready"
            | "tenant_deleted"
            | "platform_org";
        }
    >;
    verdict?: (input: {
      orgId: string;
      checksVersion?: string | null;
    }) => Promise<{ status: "pass" | "block" | "unverified" | "missing"; reason?: string }>;
  } = {},
) {
  const routes = new Hono();
  const cursorCodec = () => options.cursorCodec ?? releaseCursorCodec();
  const listPage = { defaultLimit: 50, maxLimit: 200 } as const;
  const rejectQuery = (
    c: Context,
    issues: readonly { path: PropertyKey[]; message: string }[],
    label: string,
  ): never => {
    if (issues.some((issue) => issue.path[0] === "limit" || issue.path[0] === "cursor")) {
      parsePageQuery(c, listPage);
    }
    const issue = issues[0];
    throw new ValidationError(
      issue?.path.join(".") || label,
      issue?.message ?? `Invalid ${label}`,
    );
  };

  routes.post("/", async (c) => {
    const denied = await denyUnless(c, PERMISSIONS.RELEASES_WRITE);
    if (denied) return denied;

    const parsed = createReleaseSchema.safeParse(await readJsonBody(c));
    if (!parsed.success) {
      return c.json({ error: "Invalid release", details: parsed.error.flatten() }, 400);
    }

    const release = await service.create(
      getOrgId(c),
      parsed.data,
      getUserId(c)?.trim() || "system",
    );
    return created(c, parseWire(releaseRouteTable.create.response, release, "release"));
  });

  routes.get("/", async (c) => {
    const denied = await denyUnless(c, PERMISSIONS.RELEASES_READ);
    if (denied) return denied;
    const parsed = releaseListQuerySchema.safeParse(c.req.query());
    if (!parsed.success) rejectQuery(c, parsed.error.issues, "releases query");
    const request = parsePageRequest<CursorPosition>(c, {
      codec: cursorCodec(),
      kind: RELEASES_CURSOR_KIND,
      fingerprint: releaseListFingerprint(),
      ...listPage,
    });
    const page = await service.listPage(getOrgId(c), {
      limit: request.limit,
      position: request.position === null ? null : assertReleaseCursorPosition(request.position),
    });
    return ok(c, parseWire(releaseRouteTable.list.response, page, "releases"));
  });

  routes.post("/prune", async (c) => {
    const denied = await denyUnless(c, PERMISSIONS.RELEASES_WRITE);
    if (denied) return denied;
    // `null`, not `{}`: a malformed body must fail the schema. Defaulting here would prune with `keep: 3` because
    // the client sent something unreadable.
    const parsed = pruneSchema.safeParse(await readJsonBody(c));
    if (!parsed.success) {
      return c.json({ error: "Invalid prune request", details: parsed.error.flatten() }, 400);
    }
    return ok(
      c,
      parseWire(
        releaseRouteTable.prune.response,
        await retention.prune(getOrgId(c), parsed.data.keep),
        "release prune",
      ),
    );
  });

  /**
   * Wave rollout.
   *
   * `dryRun` (default) returns the plan and writes nothing. `dryRun: false` promotes every **eligible** org and
   * reports per-org results; a failure on one org never rolls back the others — partial failure is reported, not
   * hidden. Attribution comes from the pointer service, which writes one audit row per move.
   */
  routes.post("/:id/rollout", async (c) => {
    const operator = await requirePlatformOperator(c);
    if (operator instanceof Response) return operator;

    if (!operator.permissions.includes(PERMISSIONS.RELEASES_PLATFORM_WRITE)) {
      return c.json({ error: "Forbidden" }, 403);
    }

    const parsed = rolloutSchema.safeParse(await readJsonBody(c));
    if (!parsed.success) {
      return c.json({ error: "Invalid rollout", details: parsed.error.flatten() }, 400);
    }

    const platformOrg = process.env.PLATFORM_ORG_ID?.trim();
    if (!platformOrg) return c.json({ error: "Platform operator is not configured" }, 503);

    const release = await service.getAnyOrg(c.req.param("id"));
    if (release.orgId !== platformOrg) {
      return c.json({ error: "A platform release is required for a rollout" }, 409);
    }
    if (release.state !== "ready") {
      return c.json({ error: `Release ${release.id} is ${release.state}` }, 409);
    }
    assertMigrationsPromotable(release);

    const dryRun = parsed.data.dryRun !== false;
    const orgIds = [...new Set(parsed.data.orgIds)];
    const results: Array<{
      orgId: string;
      status: "eligible" | "skipped" | "promoted" | "failed";
      reason?: string;
      error?: string;
      blockedBy?: string[];
      failingCheckIds?: string[];
    }> = [];
    for (const orgId of orgIds) {
      if (orgId === platformOrg) {
        results.push({ orgId, status: "skipped", reason: "platform_org" });
        continue;
      }
      // Fail closed: an org the directory does not know, or one it excludes, is never eligible. Without this a
      // typo'd id (or a suspended tenant) was reported as eligible and would have been written on the real path.
      if (options.selectability) {
        const verdict = await options.selectability(orgId);
        if (!verdict.selectable) {
          results.push({ orgId, status: "skipped", reason: verdict.reason });
          continue;
        }
      }
      const currentPointer = await pointer.get(orgId);
      if (currentPointer?.releaseId === release.id) {
        results.push({ orgId, status: "skipped", reason: "already_on_release" });
        continue;
      }
      // Verdict before promotion: a tenant whose own gate did not pass is never eligible. `missing` is skipped
      // too — "we have no decision" is not evidence that the tenant is safe to move.
      if (options.verdict) {
        const verdict = await options.verdict({
          orgId,
          checksVersion: release.checksVersion ?? null,
        });
        if (verdict.status !== "pass") {
          const reason =
            verdict.status === "missing"
              ? "no_verdict"
              : verdict.status === "block"
                ? "verdict_blocked"
                : "verdict_unverified";
          results.push({ orgId, status: "skipped", reason });
          continue;
        }
      }
      results.push({ orgId, status: dryRun ? "eligible" : "promoted" });
      if (dryRun) continue;

      // Real promotion. `pointer.promote` writes the pointer and one audit row per org; a throw here is that
      // org's failure only, so the rest of the wave still runs.
      try {
        await pointer.promote(orgId, release.id, operator.userId, {
          platformOrgId: platformOrg,
          actorType: "service",
        });
      } catch (cause) {
        const last = results.at(-1);
        if (last) {
          last.status = "failed";
          last.error = cause instanceof Error ? cause.message : String(cause);
          if (cause instanceof ConflictError && cause.details) {
            // A gate refusal carries the gates that blocked the move. The wave row must show that, not only the
            // prose: an operator reading the result set needs to know which gate stopped the tenant.
            const details = cause.details as {
              blockedBy?: unknown;
              failingCheckIds?: unknown;
            };
            if (Array.isArray(details.blockedBy)) {
              last.blockedBy = details.blockedBy.filter(
                (value): value is string => typeof value === "string",
              );
            }
            if (Array.isArray(details.failingCheckIds)) {
              last.failingCheckIds = details.failingCheckIds.filter(
                (value): value is string => typeof value === "string",
              );
            }
          }
        }
      }
    }

    const summary = {
      promoted: results.filter((row) => row.status === "promoted").length,
      failed: results.filter((row) => row.status === "failed").length,
      skipped: results.filter((row) => row.status === "skipped").length,
      eligible: results.filter((row) => row.status === "eligible").length,
    };

    return ok(
      c,
      parseWire(
        releaseRouteTable.deploy.response,
        { releaseId: release.id, dryRun, summary, results },
        "release deploy",
      ),
    );
  });

  routes.get("/pointer", async (c) => {
    const denied = await denyUnless(c, PERMISSIONS.RELEASES_READ);
    if (denied) return denied;
    return ok(
      c,
      parseWire(
        releaseRouteTable.pointer.response,
        await pointer.get(getOrgId(c)),
        "release pointer",
      ),
    );
  });

  routes.post("/pointer/rollback", async (c) => {
    const denied = await denyUnless(c, PERMISSIONS.RELEASES_WRITE);
    if (denied) return denied;
    return ok(
      c,
      parseWire(
        releaseRouteTable.pointerRollback.response,
        await pointer.rollback(getOrgId(c), getUserId(c)?.trim() || "system"),
        "release pointer rollback",
      ),
    );
  });

  routes.post("/pointer/channel", async (c) => {
    const denied = await denyUnless(c, PERMISSIONS.RELEASES_WRITE);
    if (denied) return denied;
    const parsed = channelAssignSchema.safeParse(await readJsonBody(c));
    if (!parsed.success) return c.json({ error: "Invalid channel assignment" }, 400);
    return ok(
      c,
      parseWire(
        releaseRouteTable.pointerAssignChannel.response,
        await pointer.assignChannel(
          getOrgId(c),
          parsed.data.channel,
          getUserId(c)?.trim() || "system",
        ),
        "release pointer channel",
      ),
    );
  });

  routes.delete("/pointer/channel", async (c) => {
    const denied = await denyUnless(c, PERMISSIONS.RELEASES_WRITE);
    if (denied) return denied;
    return ok(
      c,
      parseWire(
        releaseRouteTable.pointerClearChannel.response,
        await pointer.clearChannel(getOrgId(c), getUserId(c)?.trim() || "system"),
        "release pointer clear channel",
      ),
    );
  });

  routes.get("/channels", async (c) => {
    const denied = await denyUnless(c, PERMISSIONS.RELEASES_READ);
    if (denied) return denied;
    const parsed = releaseChannelListQuerySchema.safeParse(c.req.query());
    if (!parsed.success) rejectQuery(c, parsed.error.issues, "release channels query");
    const request = parsePageRequest<CursorPosition>(c, {
      codec: cursorCodec(),
      kind: RELEASE_CHANNELS_CURSOR_KIND,
      fingerprint: releaseChannelListFingerprint(),
      ...listPage,
    });
    const page = await channels.listPage(getOrgId(c), {
      limit: request.limit,
      position:
        request.position === null
          ? null
          : assertReleaseChannelCursorPosition(request.position),
    });
    return ok(
      c,
      parseWire(
        releaseRouteTable.channels.response,
        page,
        "release channels",
      ),
    );
  });

  routes.post("/channels/:channel/activate", async (c) => {
    const denied = await denyUnless(c, PERMISSIONS.RELEASES_WRITE);
    if (denied) return denied;
    const parsed = channelActivateSchema.safeParse(await readJsonBody(c));
    if (!parsed.success) return c.json({ error: "Invalid channel activation" }, 400);
    return ok(
      c,
      parseWire(
        releaseRouteTable.channelActivate.response,
        await channels.activate(
          getOrgId(c),
          c.req.param("channel"),
          parsed.data.releaseId,
          getUserId(c)?.trim() || "system",
        ),
        "release channel",
      ),
    );
  });

  routes.post("/channels/:channel/rollback", async (c) => {
    const denied = await denyUnless(c, PERMISSIONS.RELEASES_WRITE);
    if (denied) return denied;
    return ok(
      c,
      parseWire(
        releaseRouteTable.channelRollback.response,
        await channels.rollback(
          getOrgId(c),
          c.req.param("channel"),
          getUserId(c)?.trim() || "system",
        ),
        "release channel",
      ),
    );
  });

  routes.get("/environments", async (c) => {
    const denied = await denyUnless(c, PERMISSIONS.RELEASES_READ);
    if (denied) return denied;
    const parsed = releaseEnvironmentListQuerySchema.safeParse(c.req.query());
    if (!parsed.success) rejectQuery(c, parsed.error.issues, "release environments query");
    const request = parsePageRequest<CursorPosition>(c, {
      codec: cursorCodec(),
      kind: RELEASE_ENVIRONMENTS_CURSOR_KIND,
      fingerprint: releaseEnvironmentListFingerprint(),
      ...listPage,
    });
    const page = await environments.listPage(getOrgId(c), {
      limit: request.limit,
      position:
        request.position === null
          ? null
          : assertReleaseEnvironmentCursorPosition(request.position),
    });
    return ok(
      c,
      parseWire(
        releaseRouteTable.environments.response,
        page,
        "release environments",
      ),
    );
  });

  routes.post("/environments/:name/rollback", async (c) => {
    const denied = await denyUnless(c, PERMISSIONS.RELEASES_WRITE);
    if (denied) return denied;
    return ok(
      c,
      parseWire(
        releaseRouteTable.environmentRollback.response,
        await environments.rollback(
          getOrgId(c),
          c.req.param("name"),
          getUserId(c)?.trim() || "system",
        ),
        "release environment",
      ),
    );
  });

  routes.post("/:id/preview", async (c) => {
    const denied = await denyUnless(c, PERMISSIONS.RELEASES_WRITE);
    if (denied) return denied;
    return ok(
      c,
      parseWire(
        releaseRouteTable.environmentPreview.response,
        await environments.preview(
          getOrgId(c),
          c.req.param("id"),
          getUserId(c)?.trim() || "system",
        ),
        "release environment",
      ),
    );
  });

  routes.post("/:id/activate", async (c) => {
    const denied = await denyUnless(c, PERMISSIONS.RELEASES_WRITE);
    if (denied) return denied;
    // `null`, not `{}`: an unreadable body must not default to switching the `production` selector.
    const parsed = activateSchema.safeParse(await readJsonBody(c));
    if (!parsed.success) {
      return c.json({ error: "Invalid activation", details: parsed.error.flatten() }, 400);
    }
    return ok(
      c,
      parseWire(
        releaseRouteTable.environmentActivate.response,
        await environments.activate(
          getOrgId(c),
          c.req.param("id"),
          parsed.data.environment,
          getUserId(c)?.trim() || "system",
        ),
        "release environment",
      ),
    );
  });

  /**
   * Evaluate the release gate: detect what changed, skip what did not, record why, derive the verdict.
   *
   * `dryRun: true` returns the same plan without writing Evidence. A recorded skip is never silent — it appears in
   * the response and in `platform.release.gate` Evidence with its key, its reason and the release it was compared
   * against — and a skipped gate can never make the decision `pass`.
   *
   * Policy (§6.4: "an agent may propose; it may not promote"): reading and previewing use the agent-capable guard,
   * so an agent with the platform read permission may propose. Recording a decision is an audited write and stays
   * on the human-only helper.
   */
  routes.post("/:id/gate", async (c) => {
    const reader = await requireActorPermission(c, PERMISSIONS.RELEASES_PLATFORM_READ);
    if (reader instanceof Response) return reader;

    // An absent body uses the defaults; only unparseable JSON is a 400.
    const parsed = gateSchema.safeParse(await readJsonBody(c));
    if (!parsed.success) {
      return c.json({ error: "Invalid gate request", details: parsed.error.flatten() }, 400);
    }

    // A recorded decision is a write. Reading is enough to preview one, and only the recording branch may append
    // Evidence — mirroring `/:id/rollout`, where the dry run is the read-only shape of a write route.
    if (!parsed.data.dryRun) {
      const deniedWrite = await denyUnless(c, PERMISSIONS.RELEASES_PLATFORM_WRITE);
      if (deniedWrite) return deniedWrite;
    }

    const platformOrg = process.env.PLATFORM_ORG_ID?.trim();
    if (!platformOrg) return c.json({ error: "Platform operator is not configured" }, 503);

    const release = await service.getAnyOrg(c.req.param("id"));
    if (release.orgId !== platformOrg) {
      return c.json({ error: "A platform release is required for a gate decision" }, 409);
    }

    // The control is the release this one would replace; an explicit id wins, for a rehearsal against another.
    const control = parsed.data.controlReleaseId
      ? await service.getAnyOrg(parsed.data.controlReleaseId)
      : await resolveControl(environments, service, platformOrg, release);
    // A tenant's own release is never a platform release's predecessor, and comparing against one would answer a
    // question about another org's artifacts (the per-gate change status). Refuse instead of guessing.
    if (control && control.orgId !== platformOrg) {
      return c.json({ error: "A gate control must be a platform release" }, 409);
    }

    const input = { release, control };
    const evaluation = parsed.data.dryRun
      ? gate.preview(input)
      : await gate.record({ ...input, actor: getUserId(c)?.trim() || "system" });

    return ok(c, parseWire(releaseRouteTable.releaseGate.response, evaluation, "release gate"));
  });

  /** The recorded gate decision for a release, as it was recorded. Read-only, so an agent may propose from it. */
  routes.get("/:id/gate", async (c) => {
    const reader = await requireActorPermission(c, PERMISSIONS.RELEASES_PLATFORM_READ);
    if (reader instanceof Response) return reader;

    const platformOrg = process.env.PLATFORM_ORG_ID?.trim();
    if (!platformOrg) return c.json({ error: "Platform operator is not configured" }, 503);

    const release = await service.getAnyOrg(c.req.param("id"));
    if (release.orgId !== platformOrg) {
      return c.json({ error: "A platform release is required for a gate decision" }, 409);
    }

    const evaluation = await gate.latest(release.orgId, release.id);
    if (!evaluation) {
      return c.json({ error: "No gate decision recorded for this release" }, 404);
    }
    return ok(
      c,
      parseWire(releaseRouteTable.releaseGateDecision.response, evaluation, "release gate"),
    );
  });

  /**
   * The differential run (RFC §4/§9/§10).
   *
   * The body carries what the checks observed, never a verdict (§5 rule 4). Detection happens here, the unchanged
   * gates stay skipped, and only the gates with no skip key are folded from the evidence; a family the caller omits
   * stays unverified. When a runner is wired by the composition root and no evidence is posted, the gate asks that
   * runner to execute exactly the gates that must run.
   *
   * Policy matches `/:id/gate`: reading/previewing uses the agent-capable guard, recording is a human-only audited
   * write (§6.4). `dryRun` returns the same decision without writing Evidence.
   */
  routes.post("/:id/differential", async (c) => {
    const reader = await requireActorPermission(c, PERMISSIONS.RELEASES_PLATFORM_READ);
    if (reader instanceof Response) return reader;

    const parsed = releaseRouteTable.releaseDifferential.request.safeParse(await readJsonBody(c));
    if (!parsed.success) {
      return c.json(
        { error: "Invalid differential request", details: parsed.error.flatten() },
        400,
      );
    }

    // A recorded decision is a write; a dry run is not, which is what lets an agent propose a differential.
    if (!parsed.data.dryRun) {
      const deniedWrite = await denyUnless(c, PERMISSIONS.RELEASES_PLATFORM_WRITE);
      if (deniedWrite) return deniedWrite;
    }

    const platformOrg = process.env.PLATFORM_ORG_ID?.trim();
    if (!platformOrg) return c.json({ error: "Platform operator is not configured" }, 503);

    const release = await service.getAnyOrg(c.req.param("id"));
    if (release.orgId !== platformOrg) {
      return c.json({ error: "A platform release is required for a gate decision" }, 409);
    }

    const control = parsed.data.controlReleaseId
      ? await service.getAnyOrg(parsed.data.controlReleaseId)
      : await resolveControl(environments, service, platformOrg, release);
    if (control && control.orgId !== platformOrg) {
      return c.json({ error: "A gate control must be a platform release" }, 409);
    }
    if (control?.id === release.id) {
      return c.json({ error: "A differential cannot compare a release with itself" }, 409);
    }

    // Validate the posted observation against the release/control it claims to be about **before** the service can
    // fold and persist it. A mismatch is a caller error (400), not a stored decision: evidence is append-only, and
    // a row the reader refuses would brick every later read and promotion of this release.
    if (parsed.data.diff) {
      const diff = parsed.data.diff;
      if (
        diff.candidateReleaseId !== release.id ||
        diff.checksVersion !== release.checksVersion ||
        control === null ||
        diff.controlReleaseId !== control.id
      ) {
        return c.json(
          {
            error: "The diff does not compare this release against the stated control",
            details: {
              candidateReleaseId: release.id,
              controlReleaseId: control?.id ?? null,
              checksVersion: release.checksVersion,
            },
          },
          400,
        );
      }
    }

    // Only the families the caller reported travel on. An absent family is "not run", which the fold leaves
    // unverified; it is never an empty family, which the wire refuses.
    const differential: DifferentialEvidence = {
      ...(parsed.data.diff ? { diff: parsed.data.diff } : {}),
      ...(parsed.data.contracts ? { contracts: parsed.data.contracts } : {}),
      ...(parsed.data.data ? { data: parsed.data.data } : {}),
      ...(parsed.data.environment ? { environment: parsed.data.environment } : {}),
    };
    const hasEvidence = Object.keys(differential).length > 0;

    const evaluation = await gate.run({
      release,
      control,
      ...(hasEvidence ? { differential } : {}),
      actor: getUserId(c)?.trim() || "system",
      dryRun: parsed.data.dryRun,
    });

    return ok(
      c,
      parseWire(releaseRouteTable.releaseDifferential.response, evaluation, "release differential"),
    );
  });

  /** The latest decision's differential. The same record `GET /:id/gate` reads; there is no second store. */
  routes.get("/:id/differential", async (c) => {
    const reader = await requireActorPermission(c, PERMISSIONS.RELEASES_PLATFORM_READ);
    if (reader instanceof Response) return reader;

    const platformOrg = process.env.PLATFORM_ORG_ID?.trim();
    if (!platformOrg) return c.json({ error: "Platform operator is not configured" }, 503);

    const release = await service.getAnyOrg(c.req.param("id"));
    if (release.orgId !== platformOrg) {
      return c.json({ error: "A platform release is required for a gate decision" }, 409);
    }

    const evaluation = await gate.latest(release.orgId, release.id);
    if (!evaluation) {
      return c.json({ error: "No gate decision recorded for this release" }, 404);
    }
    return ok(
      c,
      parseWire(
        releaseRouteTable.releaseDifferentialRead.response,
        evaluation,
        "release differential",
      ),
    );
  });

  /**
   * Record an acknowledgement of an `unverified` decision (RFC §5: promotion may proceed only with one).
   *
   * A `block` is never acknowledgeable — it is fixed or rolled back — and a `pass` needs no acknowledgement. The
   * record names the decision's evidence id, so it cannot be reused for a later decision. A human-only audited
   * write, like recording a decision.
   */
  routes.post("/:id/gate/acknowledge", async (c) => {
    const denied = await denyUnless(c, PERMISSIONS.RELEASES_PLATFORM_WRITE);
    if (denied) return denied;

    const parsed = releaseRouteTable.releaseGateAcknowledge.request.safeParse(
      await readJsonBody(c),
    );
    if (!parsed.success) {
      return c.json({ error: "Invalid acknowledgement", details: parsed.error.flatten() }, 400);
    }

    const platformOrg = process.env.PLATFORM_ORG_ID?.trim();
    if (!platformOrg) return c.json({ error: "Platform operator is not configured" }, 503);

    const release = await service.getAnyOrg(c.req.param("id"));
    if (release.orgId !== platformOrg) {
      return c.json({ error: "A platform release is required for a gate decision" }, 409);
    }

    const acknowledgement = await gate.acknowledge({
      orgId: release.orgId,
      releaseId: release.id,
      evidenceId: parsed.data.evidenceId,
      reason: parsed.data.reason,
      actor: getUserId(c)?.trim() || "system",
    });

    return ok(
      c,
      parseWire(
        releaseRouteTable.releaseGateAcknowledge.response,
        acknowledgement,
        "release gate acknowledgement",
      ),
    );
  });

  routes.post("/:id/promote", async (c) => {
    const denied = await denyUnless(c, PERMISSIONS.RELEASES_WRITE);
    if (denied) return denied;
    return ok(
      c,
      parseWire(
        releaseRouteTable.pointerPromote.response,
        await pointer.promote(getOrgId(c), c.req.param("id"), getUserId(c)?.trim() || "system"),
        "release pointer",
      ),
    );
  });

  routes.post("/:id/ready", async (c) => {
    const denied = await denyUnless(c, PERMISSIONS.RELEASES_WRITE);
    if (denied) return denied;
    return ok(
      c,
      parseWire(
        releaseRouteTable.markReady.response,
        await service.markReady(getOrgId(c), c.req.param("id")),
        "release",
      ),
    );
  });

  routes.get("/:id", async (c) => {
    const denied = await denyUnless(c, PERMISSIONS.RELEASES_READ);
    if (denied) return denied;
    return ok(
      c,
      parseWire(
        releaseRouteTable.get.response,
        await service.get(getOrgId(c), c.req.param("id")),
        "release",
      ),
    );
  });

  return routes;
}

/**
 * The release a candidate would replace: the environment selector's active release, or the one before it when the
 * candidate is already active (comparing a release with itself proves nothing, and `detectGateChanges` reports that
 * as `unknown` rather than `unchanged`).
 */
async function resolveControl(
  environments: EnvironmentService,
  releases: ReleaseService,
  platformOrg: string,
  release: ReleaseDTO,
): Promise<ReleaseDTO | null> {
  const environment = (await environments.list(platformOrg)).find(
    (row) => row.name === "production",
  );
  if (!environment) return null;
  const controlId =
    environment.activeReleaseId === release.id
      ? environment.previousReleaseId
      : environment.activeReleaseId;
  if (!controlId || controlId === release.id) return null;
  return releases.getAnyOrg(controlId);
}
