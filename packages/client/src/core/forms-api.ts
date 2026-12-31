import { fetchWithSessionRecovery } from "@noname/auth/session-recovery";
import {
  type ConfirmResultDto,
  capabilityPath,
  confirmResultSchema,
  type FormPasswordUnlockResultDto,
  formPasswordUnlockResultSchema,
  formsPath,
  formsRouteTable,
  type OptoutResultDto,
  optoutResultSchema,
  type PartialResultDto,
  partialResultSchema,
  type RenderedFormDto,
  type RenderFormResultDto,
  type ResumeRequestResultDto,
  type ResumeResultDto,
  renderFormResultSchema,
  resumeRequestResultSchema,
  resumeResultSchema,
  type SubmitFormResultDto,
  submitFormResultSchema,
  type UploadTicketGrantDto,
  type UploadUsageDto,
  uploadTicketGrantSchema,
  uploadUsageSchema,
} from "@noname/contracts";
import type { z } from "zod";
import { clientSessionRecoveryOptions } from "../auth/session-refresh";
import { apiHeaders } from "../auth/session";
import { unwrapData } from "../lib/api";
import { getPublishableKey } from "./publishable-key";

/**
 * Anonymous forms transport.
 *
 * Everything goes through `POST /api/capabilities/*` with the tenant's publishable key — the edge already admits that
 * path without a JWT and the origin validates the key against the edge-resolved org. No form-specific route, no new
 * credential type. The submit call is a command, so it carries `Idempotency-Key` (the same value as the form's
 * semantic `clientKey`, so a re-rendered form cannot double-submit).
 *
 * Every response is parsed against the contract (CON-01): a definition that lost its fields, or a submit result that
 * lost the server's authoritative ending, must fail in the browser rather than render a half-form.
 *
 * This deliberately does not use `apiFetch`: that helper redirects to `/login` on 401, and for an anonymous call a 401
 * means "the key rotated", not "sign in". The key is re-read from the boot document once and the call retried
 * (docs/2026-11-28/BOOTSTRAP-AND-MANIFEST.md).
 */

/**
 * A refusal the visitor (or the renderer) can act on, with the server's own code.
 *
 * The one that matters here is `HIDDEN_FIELD_ANSWERED`: the answers imply a different branch than the one the browser
 * rendered, which means a stale tab. Reloading fixes it; a field-level message would not.
 */
export class FormSubmissionError extends Error {
  constructor(
    message: string,
    readonly code: string | null,
  ) {
    super(message);
    this.name = "FormSubmissionError";
  }
}

async function postCapability<T>(
  name: string,
  input: unknown,
  schema: z.ZodType<T>,
  options: { idempotencyKey?: string } = {},
): Promise<T> {
  const call = (key: string | null) => {
    const headers = new Headers(apiHeaders());
    headers.set("Content-Type", "application/json");
    if (key) headers.set("x-publishable-key", key);
    if (options.idempotencyKey) headers.set("Idempotency-Key", options.idempotencyKey);
    return fetchWithSessionRecovery(
      capabilityPath(name),
      {
        method: "POST",
        headers,
        body: JSON.stringify({ input }),
      },
      clientSessionRecoveryOptions(),
    );
  };

  const key = await getPublishableKey();
  let res = await call(key);

  if (res.status === 401 && key) {
    // The key rotated while this tab was open: refetch the boot document once and retry once.
    const refreshed = await getPublishableKey(true);
    if (refreshed && refreshed !== key) res = await call(refreshed);
  }

  if (!res.ok) {
    let message = `HTTP ${res.status}`;
    let code: string | null = null;
    try {
      const body = (await res.json()) as {
        error?: string;
        code?: string;
        message?: string;
        details?: { message?: string };
      };
      message = body.details?.message ?? body.error ?? body.message ?? message;
      code = body.code ?? null;
    } catch {
      // Non-JSON body — keep the status message.
    }
    throw new FormSubmissionError(message, code);
  }

  const body: unknown = await res.json();
  const data = unwrapData(body);
  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    throw new FormSubmissionError("this form's response did not match its contract", "CONTRACT");
  }
  return parsed.data;
}

export type RenderedForm = RenderedFormDto;

/**
 * The render result, straight from the contract: the `closed` branch carries the operator's message and the open
 * branch carries `capture` (partial notice + captcha), so a field added to the wire shape cannot silently stay
 * unread in the browser.
 */
export type RenderFormResult = RenderFormResultDto;

/** Loads the published form a block should render. */
export async function renderPublicForm(
  slug: string,
  locale?: string,
  /** The password gate's access token (§5.3). A gated form answers the gate page without it. */
  accessToken?: string,
): Promise<RenderFormResult> {
  return postCapability<RenderFormResult>(
    "forms.render",
    {
      slug,
      ...(locale ? { locale } : {}),
      ...(accessToken ? { accessToken } : {}),
    },
    renderFormResultSchema,
  );
}

/**
 * The password gate (RFC-FORM-003 §5.3).
 *
 * Two calls, one route: with a password it trades the secret for a short-lived signed token (and the server sets the
 * matching HttpOnly cookie); with nothing it asks the origin to re-declare the cookie's session, so a reload inside
 * the TTL does not prompt again. The token travels to the capability calls because `CapabilityContext` exposes no
 * cookie jar — the cookie is the browser's copy, and the domain hands it back rather than re-deriving it.
 *
 * Not through `postCapability`: this is a route (it must set a cookie), not a capability. The path comes from the
 * contract's route table, so the client still spells no `/api/` literal of its own.
 */
export async function unlockFormPassword(
  slug: string,
  password?: string,
): Promise<FormPasswordUnlockResultDto> {
  const res = await fetchWithSessionRecovery(
    formsPath(formsRouteTable.unlockPassword, { slug }),
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      // Same-origin by default, which is what carries the cookie both ways.
      credentials: "same-origin",
      body: JSON.stringify(password === undefined ? {} : { password }),
    },
    clientSessionRecoveryOptions(),
  );
  if (!res.ok) {
    let message = `HTTP ${res.status}`;
    let code: string | null = null;
    try {
      const body = (await res.json()) as {
        error?: string;
        code?: string;
        details?: { message?: string };
      };
      message = body.details?.message ?? body.error ?? message;
      code = body.code ?? null;
    } catch {
      // Non-JSON body — keep the status message.
    }
    throw new FormSubmissionError(message, code);
  }
  const body: unknown = await res.json();
  const parsed = formPasswordUnlockResultSchema.safeParse(unwrapData(body));
  if (!parsed.success) {
    throw new FormSubmissionError("the unlock response did not match its contract", "CONTRACT");
  }
  return parsed.data;
}

export interface SubmitFormInput {
  formId: string;
  formVersion: number;
  answers: Record<string, unknown>;
  control: {
    honeypot: string;
    elapsedMs: number;
    clientKey: string;
    /** The captcha widget's token, when the form's render said one is required (RFC-FORM-003 §4). */
    captchaToken?: string;
  };
  slug?: string;
  /** The password gate's access token (§5.3); a gated form refuses the submit without it. */
  accessToken?: string;
  /** Attribution: page, locale, referrer, utm. Never answers, never identity. */
  meta?: {
    page?: string;
    locale?: string;
    referrer?: string;
    utm?: Record<string, string>;
  };
}

export type SubmitFormResult = SubmitFormResultDto;

/** Submits the answers. `clientKey` doubles as the transport idempotency key. */
export async function submitPublicForm(input: SubmitFormInput): Promise<SubmitFormResult> {
  return postCapability<SubmitFormResult>("forms.submit", input, submitFormResultSchema, {
    idempotencyKey: input.control.clientKey,
  });
}

// ---------------------------------------------------------------------------
// CAPTURE (RFC-FORM-003): bytes, abandoned rows, consent.
// ---------------------------------------------------------------------------

export interface UploadTicketInput {
  formId: string;
  formVersion: number;
  fieldKey: string;
  fileName: string;
  mimeType: string;
  bytes: number;
  /** WebCrypto sha256 of the file; signed into the PUT and verified by the bucket. */
  sha256: string;
  clientKey?: string;
  /** Per-file nonce: two files of the same size must not share an idempotency key. */
  nonce?: string;
}

/**
 * Asks for a single-use upload grant. The command needs an idempotency key that differs per file — a retried mint
 * must not create a second object — so it is the browser's semantic key plus the field and a nonce.
 */
export async function requestUploadTicket(input: UploadTicketInput): Promise<UploadTicketGrantDto> {
  return postCapability<UploadTicketGrantDto>(
    "forms.upload.ticket",
    input,
    uploadTicketGrantSchema,
    {
      idempotencyKey: `upload:${input.formId}:${input.fieldKey}:${input.clientKey ?? "anon"}:${input.bytes}:${input.nonce ?? input.fileName}`,
    },
  );
}

export interface SavePartialInput {
  formId: string;
  formVersion: number;
  answers: Record<string, unknown>;
  control: { clientKey: string };
  step?: number;
  meta?: { page?: string; locale?: string; sessionId?: string };
  /** The password gate's access token (§5.3); a gated form accepts no partial without it. */
  accessToken?: string;
}

/** Saves the half-finished row (only for a form whose render said capture is on). */
export async function savePartial(input: SavePartialInput): Promise<PartialResultDto> {
  return postCapability<PartialResultDto>("forms.partial", input, partialResultSchema, {
    idempotencyKey: `partial:${input.formId}:${input.control.clientKey}:${input.step ?? 0}`,
  });
}

/** Reopens a partial from the signed link. */
export async function resumePartial(token: string): Promise<ResumeResultDto> {
  return postCapability<ResumeResultDto>("forms.resume", { token }, resumeResultSchema);
}

/** Asks for a resume link by mail (the only version of cross-device resume that is defensible). */
export async function requestResumeLink(input: {
  formId: string;
  clientKey: string;
}): Promise<ResumeRequestResultDto> {
  return postCapability<ResumeRequestResultDto>(
    "forms.resume.request",
    input,
    resumeRequestResultSchema,
    { idempotencyKey: `resume-request:${input.formId}:${input.clientKey}` },
  );
}

/** The double-opt-in landing action. */
export async function confirmSubscription(token: string): Promise<ConfirmResultDto> {
  return postCapability<ConfirmResultDto>("forms.confirm", { token }, confirmResultSchema, {
    idempotencyKey: `confirm:${token}`,
  });
}

/**
 * The opt-out landing action. `scope: "all"` withdraws marketing consent **and** writes the channel suppression — a
 * deliberate "stop all email" from the form. The RFC 8058 header path stays consent-only (COMMS-001 §4.3, corrected
 * 2026-11-25), so this is the one place both writes happen.
 */
export async function optOutFromForm(
  token: string,
  scope: "marketing" | "all",
): Promise<OptoutResultDto> {
  return postCapability<OptoutResultDto>("forms.optout", { token, scope }, optoutResultSchema, {
    idempotencyKey: `optout:${token}:${scope}`,
  });
}

/**
 * The tenant's stored bytes against the cap — the admin retention/quota panel's storage half (RFC-FORM-003 §6).
 *
 * It goes through `postCapability` like every other capability (: the literal lives in one function, so the client's
 * `/api/` path-literal ratchet does not grow for a second call site). A deployment without upload storage refuses
 * with a validation error, which the panel renders as "usage unavailable" rather than a zero.
 */
export async function fetchUploadUsage(): Promise<UploadUsageDto> {
  return postCapability<UploadUsageDto>("forms.upload.usage", {}, uploadUsageSchema);
}
