import {
  signupRequestResultSchema,
  signupRequestSchema,
  signupSlugResultSchema,
  signupStatusResultSchema,
  signupVerifyResultSchema,
  signupVerifySchema,
} from "@noname/contracts";
import { Hono } from "hono";
import { z } from "zod";
import { ok } from "../../../../kernel/http/respond";
import type { SignupService } from "../service";

/**
 * The caller's address, as the edge saw it.
 *
 * Hashed by the limiter, never stored raw: a rate-limit table must not become a record of who tried to sign up.
 * `x-forwarded-for` first (the edge is the only writer of it in a deployment), then `x-real-ip`, then a constant
 * that lumps unidentifiable callers into one bucket — a missing address must not mean "no limit".
 */
function callerIp(headers: Headers): string {
  const forwarded = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  if (forwarded) return forwarded;
  const real = headers.get("x-real-ip")?.trim();
  return real || "unknown";
}

const statusQuery = z.object({ token: z.string().min(16).max(200) });
const retryBody = z.object({ statusToken: z.string().min(16).max(200) });
const slugQuery = z.object({ slug: z.string().trim().min(1).max(63) });

/**
 * The public signup surface.
 *
 * Mounted **without** any auth middleware: this is how a customer who has no tenant and no session gets one.
 * Every route is anonymous by design, so each one is rate limited inside the service and answers only safe
 * facts; there is no route here that reads a tenant's data.
 *
 * `c.req.json().catch(() => null)` then `safeParse`, like every other route in this repository: a malformed body
 * is a 400 with a code, not a 500.
 */
export function createSignupRoutes(service: SignupService) {
  const routes = new Hono();

  routes.post("/", async (c) => {
    const parsed = signupRequestSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: "Invalid signup request", code: "SIGNUP_INVALID_REQUEST" }, 400);
    }
    await service.request({
      email: parsed.data.email,
      slug: parsed.data.slug,
      ip: callerIp(c.req.raw.headers),
    });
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
    const result = await service.verify({
      token: parsed.data.token,
      ip: callerIp(c.req.raw.headers),
    });
    return ok(c, signupVerifyResultSchema.parse(result));
  });

  /** Poll the provisioning progress with the status token the verification returned. */
  routes.get("/status", async (c) => {
    const parsed = statusQuery.safeParse(c.req.query());
    if (!parsed.success) {
      return c.json({ error: "A signup token is required", code: "SIGNUP_INVALID_TOKEN" }, 400);
    }
    const result = await service.status({
      statusToken: parsed.data.token,
      ip: callerIp(c.req.raw.headers),
    });
    return ok(c, signupStatusResultSchema.parse(result));
  });

  /** Resume a setup that failed after the mailbox was proven. Idempotent for running and ready signups. */
  routes.post("/retry", async (c) => {
    const parsed = retryBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: "A signup token is required", code: "SIGNUP_INVALID_TOKEN" }, 400);
    }
    const result = await service.retry({
      statusToken: parsed.data.statusToken,
      ip: callerIp(c.req.raw.headers),
    });
    return ok(c, signupVerifyResultSchema.parse(result));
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
    return ok(c, signupSlugResultSchema.parse(await service.slugAvailability(parsed.data)));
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
