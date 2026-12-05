import {
  type RenderedFormDto,
  renderFormResultSchema,
  type SubmitFormResultDto,
  submitFormResultSchema,
} from "@noname/contracts";
import type { z } from "zod";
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
    return fetch(`/api/capabilities/${name}`, {
      method: "POST",
      headers,
      body: JSON.stringify({ input }),
    });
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

  const body = (await res.json()) as { data?: unknown };
  const data = unwrapData<unknown>(body);
  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    throw new FormSubmissionError("this form's response did not match its contract", "CONTRACT");
  }
  return parsed.data;
}

export type RenderedForm = RenderedFormDto;

export type RenderFormResult =
  | { closed: false; form: RenderedForm }
  | { closed: true; message: string | null };

/** Loads the published form a block should render. */
export async function renderPublicForm(slug: string, locale?: string): Promise<RenderFormResult> {
  return postCapability<RenderFormResult>(
    "forms.render",
    { slug, ...(locale ? { locale } : {}) },
    renderFormResultSchema,
  );
}

export interface SubmitFormInput {
  formId: string;
  formVersion: number;
  answers: Record<string, unknown>;
  control: { honeypot: string; elapsedMs: number; clientKey: string };
  slug?: string;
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
