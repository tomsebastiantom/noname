import type { FormDefinition } from "@noname/documents";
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
 * This deliberately does not use `apiFetch`: that helper redirects to `/login` on 401, and for an anonymous call a 401
 * means "the key rotated", not "sign in". The key is re-read from the boot document once and the call retried
 * (docs/2026-11-28/BOOTSTRAP-AND-MANIFEST.md).
 */

async function postCapability<T>(
  name: string,
  input: unknown,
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
    try {
      const body = (await res.json()) as { error?: string; message?: string };
      message = body.error ?? body.message ?? message;
    } catch {
      // Non-JSON body — keep the status message.
    }
    throw new Error(message);
  }

  const body = (await res.json()) as { data?: T };
  return unwrapData<T>(body);
}

export interface RenderedForm {
  formId: string;
  version: number;
  definition: FormDefinition;
  presentation?: unknown;
}

export type RenderFormResult =
  | { closed: false; form: RenderedForm }
  | { closed: true; message: string | null };

/** Loads the published form a block should render. */
export async function renderPublicForm(slug: string, locale?: string): Promise<RenderFormResult> {
  return postCapability<RenderFormResult>("forms.render", { slug, ...(locale ? { locale } : {}) });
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

export interface SubmitFormResult {
  submissionId: string;
  status: "submitted" | "spam";
}

/** Submits the answers. `clientKey` doubles as the transport idempotency key. */
export async function submitPublicForm(input: SubmitFormInput): Promise<SubmitFormResult> {
  return postCapability<SubmitFormResult>("forms.submit", input, {
    idempotencyKey: input.control.clientKey,
  });
}
