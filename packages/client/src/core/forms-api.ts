import type { FormDefinition } from "@noname/documents";
import { apiFetch, unwrapData } from "../lib/api";

/**
 * Anonymous forms transport.
 *
 * Everything goes through `POST /api/capabilities/*` with the tenant's publishable key — the edge already admits that
 * path without a JWT and the origin validates the key against the edge-resolved org. No form-specific route, no new
 * credential type. The submit call is a command, so it carries `Idempotency-Key` (the same value as the form's
 * semantic `clientKey`, so a re-rendered form cannot double-submit).
 */

const PUBLISHABLE_KEY_STORAGE = "noname:publishable_key";

/** Reads (and caches) the tenant's publishable key from the public catalog manifest. */
export async function getPublishableKey(force = false): Promise<string | null> {
  if (typeof sessionStorage === "undefined") return null;
  const cached = sessionStorage.getItem(PUBLISHABLE_KEY_STORAGE);
  if (cached && !force) return cached;
  if (force) sessionStorage.removeItem(PUBLISHABLE_KEY_STORAGE);
  const slug = window.location.hostname.split(".")[0] ?? "";
  try {
    const res = await fetch(`/api/tenants/${encodeURIComponent(slug)}/catalog`);
    const body = (await res.json()) as { data?: { publishableKey?: string | null } };
    const key = body.data?.publishableKey ?? null;
    if (key) sessionStorage.setItem(PUBLISHABLE_KEY_STORAGE, key);
    return key;
  } catch {
    return null;
  }
}

async function postCapability<T>(
  name: string,
  input: unknown,
  options: { idempotencyKey?: string } = {},
): Promise<T> {
  const key = await getPublishableKey();
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (key) headers["x-publishable-key"] = key;
  if (options.idempotencyKey) headers["Idempotency-Key"] = options.idempotencyKey;
  const body = await apiFetch<{ data?: T }>(`/api/capabilities/${name}`, {
    method: "POST",
    headers,
    body: JSON.stringify({ input }),
  });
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
