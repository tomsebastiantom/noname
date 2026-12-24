import type {
  SignupSlugResultDto,
  SignupStatusResultDto,
  SignupVerifyResultDto,
} from "@noname/contracts";
import {
  fetchSignupStatus,
  fetchSlugAvailability,
  requestSignup as requestSignupWire,
  retrySignup as retrySignupWire,
  verifySignup as verifySignupWire,
} from "../../signup/signup-api";
import { SignupApiError } from "../../signup/signup-errors";
import { ADMIN_STATE } from "../admin-state";
import type { CatalogActionHandler } from "./types";

/**
 * Self-serve signup actions — the catalog seam between `/signup` and the public wire layer.
 *
 * The form is a catalog component, so it must not call `fetch` or `signup-api` itself (spec-driven-ui
 * condition on this RFC). Every request goes through one of these handlers. Handlers never throw for an
 * expected API refusal: they write a structured outcome to `$state` and the form maps the code to its
 * own flat labels, so the copy stays in the layout props.
 */
export type SignupActionError = {
  code: string;
  /** A 503 after mailbox verification can still carry a resumable status token. */
  statusToken: string | null;
  /** Seconds to wait before the next poll (429 `Retry-After`). */
  retryAfterSeconds: number | null;
};

export type SignupOutcome<T> =
  | { kind: "ok"; value: T; at: number }
  | { kind: "error"; error: SignupActionError; at: number };

export type SignupSlugOutcome =
  | { slug: string; kind: "ok"; value: SignupSlugResultDto; at: number }
  | { slug: string; kind: "error"; at: number };

export type SignupActionErrorCode =
  | "SIGNUP_REQUEST_FAILED"
  | "SIGNUP_INVALID_LOCALE"
  | "SIGNUP_INVALID_TOKEN";

function outcomeError(cause: unknown, fallbackCode: string): SignupActionError {
  if (cause instanceof SignupApiError) {
    return {
      code: cause.code,
      statusToken: cause.statusToken,
      retryAfterSeconds: cause.retryAfterSeconds,
    };
  }
  return { code: fallbackCode, statusToken: null, retryAfterSeconds: null };
}

function writeError(
  setState: (path: string, value: unknown) => void,
  path: string,
  error: SignupActionError,
): void {
  setState(path, { kind: "error", error, at: Date.now() } satisfies SignupOutcome<never>);
}

async function writeOutcome<T>(
  setState: (path: string, value: unknown) => void,
  path: string,
  run: () => Promise<T>,
  fallbackCode: string,
): Promise<void> {
  try {
    const value = await run();
    setState(path, { kind: "ok", value, at: Date.now() } satisfies SignupOutcome<T>);
  } catch (cause) {
    writeError(setState, path, outcomeError(cause, fallbackCode));
  }
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** Only the newest slug check may write, so a slow "ab" response cannot overwrite "abc". */
let slugGeneration = 0;

type VerifyOutcome = SignupOutcome<SignupVerifyResultDto>;

/**
 * A verification token is one-shot: the server consumes it on the first call, so a remount of the
 * signup page (page-loader/session settling, StrictMode's double effect) must not POST it a second
 * time and turn a successful verification into `SIGNUP_INVALID_TOKEN`. This module-level flight keeps
 * the in-flight promise shared by every caller and replays a settled success/resumable outcome for the
 * same token. A dead/spent token or a transport error is not cached, so a genuine retry can run.
 */
let verifyFlight: { token: string; promise: Promise<VerifyOutcome> } | null = null;
let verifySettled: { token: string; outcome: VerifyOutcome } | null = null;

async function runVerify(token: string): Promise<VerifyOutcome> {
  if (verifySettled?.token === token) return verifySettled.outcome;
  if (verifyFlight?.token === token) return verifyFlight.promise;
  const promise = (async (): Promise<VerifyOutcome> => {
    try {
      const value = await verifySignupWire(token);
      const outcome = { kind: "ok", value, at: Date.now() } satisfies VerifyOutcome;
      verifySettled = { token, outcome };
      return outcome;
    } catch (cause) {
      const error = outcomeError(cause, "SIGNUP_REQUEST_FAILED");
      const outcome = { kind: "error", error, at: Date.now() } satisfies VerifyOutcome;
      // A 503 after the mailbox was proven still consumed the token and carries the resumable status
      // token: replay that outcome on a remount rather than sending the spent token again.
      if (error.statusToken) verifySettled = { token, outcome };
      return outcome;
    } finally {
      if (verifyFlight?.token === token) verifyFlight = null;
    }
  })();
  verifyFlight = { token, promise };
  return promise;
}

export const signupActions = {
  checkSignupSlug: (async (params, setState) => {
    const slug = text((params as { slug?: unknown } | null | undefined)?.slug);
    if (!slug) return;
    const generation = ++slugGeneration;
    try {
      const value = await fetchSlugAvailability(slug);
      if (generation !== slugGeneration) return;
      setState(ADMIN_STATE.signup.slug, {
        slug,
        kind: "ok",
        value,
        at: Date.now(),
      } satisfies SignupSlugOutcome);
    } catch {
      if (generation !== slugGeneration) return;
      // Availability is an enhancement, not a gate: a failed probe leaves the hint at its default.
      setState(ADMIN_STATE.signup.slug, {
        slug,
        kind: "error",
        at: Date.now(),
      } satisfies SignupSlugOutcome);
    }
  }) satisfies CatalogActionHandler,

  requestSignup: (async (params, setState) => {
    const input = (params ?? {}) as { email?: unknown; slug?: unknown; defaultLocale?: unknown };
    const email = text(input.email);
    const slug = text(input.slug).toLowerCase();
    const defaultLocale = text(input.defaultLocale);
    if (!defaultLocale) {
      writeError(setState, ADMIN_STATE.signup.request, {
        code: "SIGNUP_INVALID_LOCALE" satisfies SignupActionErrorCode,
        statusToken: null,
        retryAfterSeconds: null,
      });
      return;
    }
    if (!email || !slug) {
      writeError(setState, ADMIN_STATE.signup.request, {
        code: "SIGNUP_REQUEST_FAILED" satisfies SignupActionErrorCode,
        statusToken: null,
        retryAfterSeconds: null,
      });
      return;
    }
    await writeOutcome(
      setState,
      ADMIN_STATE.signup.request,
      () => requestSignupWire({ email, slug, defaultLocale }),
      "SIGNUP_REQUEST_FAILED",
    );
  }) satisfies CatalogActionHandler,

  verifySignup: (async (params, setState) => {
    const token = text((params as { token?: unknown } | null | undefined)?.token);
    if (!token) {
      writeError(setState, ADMIN_STATE.signup.verify, {
        code: "SIGNUP_INVALID_TOKEN",
        statusToken: null,
        retryAfterSeconds: null,
      });
      return;
    }
    const outcome = await runVerify(token);
    setState(ADMIN_STATE.signup.verify, outcome);
  }) satisfies CatalogActionHandler,

  loadSignupStatus: (async (params, setState) => {
    const statusToken = text((params as { statusToken?: unknown } | null | undefined)?.statusToken);
    if (!statusToken) return;
    await writeOutcome<SignupStatusResultDto>(
      setState,
      ADMIN_STATE.signup.status,
      () => fetchSignupStatus(statusToken),
      "SIGNUP_REQUEST_FAILED",
    );
  }) satisfies CatalogActionHandler,

  retrySignup: (async (params, setState) => {
    const statusToken = text((params as { statusToken?: unknown } | null | undefined)?.statusToken);
    if (!statusToken) {
      writeError(setState, ADMIN_STATE.signup.retry, {
        code: "SIGNUP_REQUEST_FAILED",
        statusToken: null,
        retryAfterSeconds: null,
      });
      return;
    }
    await writeOutcome<SignupVerifyResultDto>(
      setState,
      ADMIN_STATE.signup.retry,
      () => retrySignupWire(statusToken),
      "SIGNUP_REQUEST_FAILED",
    );
  }) satisfies CatalogActionHandler,
};
