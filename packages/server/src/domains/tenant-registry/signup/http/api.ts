import {
  SIGNUP_STATUS_STEPS,
  signupRequestResultSchema,
  signupRequestSchema,
  signupSlugResultSchema,
  signupStatusResultSchema,
  signupStatusStepsSchema,
  signupVerifyResultSchema,
  signupVerifySchema,
} from "@noname/contracts";
import type { Context } from "hono";
import { Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { z } from "zod";
import { ok } from "../../../../kernel/http/respond";
import { SignupError } from "../errors";
import type { SignupService } from "../service";

/**
 * The client's address, as the **edge** stamps it.
 *
 * The edge rebuilds request headers and forwards neither `x-forwarded-for` nor `x-real-ip`; it writes the
 * platform's source address under `x-client-address` (`packages/workers/src/routes/proxy.ts`). Reading anything
 * else first was the P0 this replaced: behind the edge every caller collapsed into one bucket, so ten requests
 * closed signup for the whole platform.
 *
 * **Deployment requirement, stated rather than assumed:** the API origin must not be publicly reachable — the edge
 * is the only client. `x-client-address` is trusted here without an edge assertion because the only thing it can
 * buy a forger is a fresh rate-limit bucket for themselves (the bucket is a session, not an identity), and the
 * shared bucket still bounds the aggregate; a direct-internet API would let anyone mint unlimited buckets, which is
 * what the deployment topology prevents. The same is true of every anonymous rate limit in this repository
 * (`forms`, analytics ingest); verifying the edge HMAC here would be the stronger form and is not this lane's call.
 *
 * The fallbacks exist for a deployment without the edge (local development, a direct-origin test): they are
 * truthfully last, and `null` means "no address" — which the service turns into the deliberately looser **shared**
 * bucket instead of a single global key. It never becomes the literal string `"unknown"`, because that is not an
 * address and must not be treated as one.
 */
export function callerAddress(headers: Headers): string | null {
  const stamped = headers.get("x-client-address")?.trim();
  if (stamped) return stamped;
  // Dev/direct-origin fallbacks only: a deployment behind the edge never reaches these.
  const forwarded = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  if (forwarded) return forwarded;
  const real = headers.get("x-real-ip")?.trim();
  return real || null;
}

const statusQuery = z.object({
  token: z.string().min(16).max(200),
  steps: signupStatusStepsSchema.optional(),
});
const retryBody = z.object({ statusToken: z.string().min(16).max(200) });
const slugQuery = z.object({ slug: z.string().trim().min(1).max(63) });

/**
 * The public signup surface.
 *
 * Mounted **without** any auth middleware: this is how a customer who has no tenant and no session gets one.
 * Every route is anonymous by design, so each one is rate limited inside the service and answers only safe facts;
 * there is no route here that reads a tenant's data.
 *
 * `c.req.json().catch(() => null)` then `safeParse`, like every other route in this repository: a malformed body is
 * a 400 with a code, not a 500. The body's **shape** is therefore checked before the limiter runs; what the
 * limiter precedes is every decision that could reveal whether an address or a slug exists.
 */
export function createSignupRoutes(service: SignupService) {
  const routes = new Hono();

  /**
   * A throttled caller gets the `Retry-After` the envelope promised in its details — the header is what a browser or a
   * retrying client actually honours. Every other coded failure keeps the plain envelope.
   *
   * The body is the **same** `{ error, code, details }` shape `handleDomainError` emits for every other domain error
   * (that is why it is written here rather than thrown to the global handler: the header needs the response). Details
   * are carried because two failures are only actionable with them — `retryAfterSeconds` on a 429, and the
   * `statusToken` on a 503 after the mailbox was proven.
   */
  function refusal(c: Context, cause: SignupError) {
    const retryAfter =
      cause.code === "SIGNUP_RATE_LIMITED" ? cause.details?.retryAfterSeconds : null;
    const response = c.json(
      {
        error: cause.message,
        code: cause.code,
        ...(cause.details ? { details: cause.details } : {}),
      },
      cause.httpStatus as ContentfulStatusCode,
    );
    if (typeof retryAfter === "number") response.headers.set("Retry-After", String(retryAfter));
    return response;
  }

  routes.post("/", async (c) => {
    const parsed = signupRequestSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      // A missing/unsupported site language is the caller's own fixable input and gets its own code
      // (details.field = defaultLocale) so the form can point at the selector instead of showing a
      // generic invalid-request message.
      if (parsed.error.issues.some((issue) => issue.path[0] === "defaultLocale")) {
        return c.json(
          {
            error: "Choose a supported site language.",
            code: "SIGNUP_INVALID_LOCALE",
            details: { field: "defaultLocale" },
          },
          400,
        );
      }
      return c.json({ error: "Invalid signup request", code: "SIGNUP_INVALID_REQUEST" }, 400);
    }
    try {
      await service.request({
        email: parsed.data.email,
        slug: parsed.data.slug,
        defaultLocale: parsed.data.defaultLocale,
        address: callerAddress(c.req.raw.headers),
      });
    } catch (cause) {
      if (cause instanceof SignupError) return refusal(c, cause);
      throw cause;
    }
    // The constant body is the enumeration defence (see `pendingEmailBody`), so it is constructed here rather
    // than echoed from the service result — the two cannot drift into telling a caller something. 202 because the
    // work (a mail, possibly nothing) happens after the answer. Parsed on the way out like every other responder
    // in this domain: the constant body is a contract, not a convenience.
    return ok(c, signupRequestResultSchema.parse(pendingEmailBody()), 202);
  });

  routes.post("/verify", async (c) => {
    const parsed = signupVerifySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: "Invalid verification link", code: "SIGNUP_INVALID_TOKEN" }, 400);
    }
    try {
      const result = await service.verify({
        token: parsed.data.token,
        address: callerAddress(c.req.raw.headers),
      });
      return ok(c, signupVerifyResultSchema.parse(result));
    } catch (cause) {
      if (cause instanceof SignupError) return refusal(c, cause);
      throw cause;
    }
  });

  /** Poll the provisioning progress with the status token the verification returned. */
  routes.get("/status", async (c) => {
    const parsed = statusQuery.safeParse(c.req.query());
    if (!parsed.success) {
      return c.json({ error: "A signup token is required", code: "SIGNUP_INVALID_TOKEN" }, 400);
    }
    try {
      // `?steps=v2` opts into the current seven-step vocabulary; no/unknown-client requests keep the legacy six.
      const result = await service.status({
        statusToken: parsed.data.token,
        steps: parsed.data.steps ?? SIGNUP_STATUS_STEPS.legacy,
      });
      return ok(c, signupStatusResultSchema.parse(result));
    } catch (cause) {
      if (cause instanceof SignupError) return refusal(c, cause);
      throw cause;
    }
  });

  /** Resume a setup that failed after the mailbox was proven. Idempotent for running and ready signups. */
  routes.post("/retry", async (c) => {
    const parsed = retryBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: "A signup token is required", code: "SIGNUP_INVALID_TOKEN" }, 400);
    }
    try {
      const result = await service.retry({
        statusToken: parsed.data.statusToken,
        address: callerAddress(c.req.raw.headers),
      });
      return ok(c, signupVerifyResultSchema.parse(result));
    } catch (cause) {
      if (cause instanceof SignupError) return refusal(c, cause);
      throw cause;
    }
  });

  /**
   * Slug availability, for the form's inline feedback.
   *
   * Public on purpose: a slug is a hostname, and every hostname is already public. Answering here keeps the
   * "taken" answer out of the signup request, where an unmetered probe would be an oracle for emails.
   */
  routes.get("/slug", async (c) => {
    const parsed = slugQuery.safeParse(c.req.query());
    if (!parsed.success) {
      return c.json({ error: "A site address is required", code: "SIGNUP_INVALID_SLUG" }, 400);
    }
    try {
      const result = await service.slugAvailability({
        ...parsed.data,
        address: callerAddress(c.req.raw.headers),
      });
      return ok(c, signupSlugResultSchema.parse(result));
    } catch (cause) {
      if (cause instanceof SignupError) return refusal(c, cause);
      throw cause;
    }
  });

  return routes;
}

/**
 * The constant body of `POST /api/signup`.
 *
 * Stated once because it is a security property, not a decoration: `{ status: "pending_email" }` for every
 * accepted request — new address, existing address, repeat. Adding `sent` or `exists` here would turn the
 * endpoint into an email-enumeration oracle.
 */
export function pendingEmailBody(): { status: "pending_email" } {
  return { status: "pending_email" };
}
