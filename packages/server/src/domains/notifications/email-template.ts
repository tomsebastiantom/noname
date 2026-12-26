import type { Spec } from "@json-render/core";
import { renderToHtml, renderToPlainText } from "@json-render/react-email";
import { parseRichTextFieldValue, renderRichTextForEmail } from "@noname/documents";
import {
  NOTIFICATION_EMAIL_CONTENT_TYPE,
  normalizeNotificationTemplateKey,
} from "@noname/notification-defaults";
import { coerceScalarString } from "@noname/shared";
import type { ContentDocumentService } from "../../kernel/documents/ports";

export { NOTIFICATION_EMAIL_CONTENT_TYPE } from "@noname/notification-defaults";

export type NotificationEmailCategory = "transactional" | "operational" | "marketing";

export interface LoadedNotificationEmail {
  templateKey: string;
  subject: string;
  spec: Spec;
  category: NotificationEmailCategory;
  /** RFC-COMMS-002 §5 — optional per-channel content; absent means the email body is reused. */
  channels?: NotificationChannelContent;
}

export interface NotificationChannelContent {
  sms?: { body: string };
  in_app?: { title: string; body: string; deepLink?: string };
  push?: { title: string; body: string; deepLink?: string };
}

/** Beyond this an SMS is several segments; the rendered body is truncated at a word boundary. */
export const NOTIFICATION_SMS_MAX_CHARS = 320;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const TEMPLATE_KEY_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function isEmailSpec(value: unknown): value is Spec {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.root === "string" &&
    record.elements !== null &&
    typeof record.elements === "object"
  );
}

export function parseNotificationEmailEntry(
  data: Record<string, unknown>,
): LoadedNotificationEmail | null {
  const templateKey = normalizeNotificationTemplateKey(coerceScalarString(data.template_key));
  if (!templateKey || !TEMPLATE_KEY_PATTERN.test(templateKey)) {
    return null;
  }

  const subject = coerceScalarString(data.subject).trim();
  if (!subject || !isEmailSpec(data.spec)) {
    return null;
  }

  const categoryRaw = coerceScalarString(data.category, "transactional").trim().toLowerCase();
  const category: NotificationEmailCategory =
    categoryRaw === "marketing"
      ? "marketing"
      : categoryRaw === "operational" || categoryRaw === "agent"
        ? "operational"
        : "transactional";

  return {
    templateKey,
    subject,
    spec: data.spec,
    category,
    channels: parseChannelContent(data.channels),
  };
}

/**
 * Per-channel copy (RFC-COMMS-002 §5). Invalid entries are dropped rather than failing the whole
 * template: a bad deep link or an empty body disables that channel and the send falls back to the
 * email body, which is the pre-002 behaviour. Dropping is logged by the caller's tests, not at send
 * time — a template must not make a message silently un-sendable.
 */
export function parseChannelContent(raw: unknown): NotificationChannelContent | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  const content: NotificationChannelContent = {};

  const sms = record.sms;
  if (sms && typeof sms === "object") {
    const body = (sms as { body?: unknown }).body;
    if (typeof body === "string" && body.trim()) content.sms = { body: body.trim() };
  }

  for (const key of ["in_app", "push"] as const) {
    const entry = record[key];
    if (!entry || typeof entry !== "object") continue;
    const { title, body, deepLink } = entry as {
      title?: unknown;
      body?: unknown;
      deepLink?: unknown;
    };
    if (typeof title !== "string" || !title.trim()) continue;
    if (typeof body !== "string" || !body.trim()) continue;
    if (deepLink !== undefined && (typeof deepLink !== "string" || !isSafeDeepLink(deepLink))) {
      continue;
    }
    content[key] = {
      title: title.trim(),
      body: body.trim(),
      ...(typeof deepLink === "string" ? { deepLink } : {}),
    };
  }

  return Object.keys(content).length > 0 ? content : undefined;
}

/** Deep links are paths the app resolves; an absolute URL in a notification is a phishing vector. */
export function isSafeDeepLink(value: string): boolean {
  return value.startsWith("/") && !value.startsWith("//");
}

/** Same `{{var}}` syntax as the email subject; no second template language. */
export function renderChannelText(template: string, variables: Record<string, string>): string {
  return template.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (_match, key: string) => {
    const value = variables[key];
    return value === undefined ? "" : value;
  });
}

/** Truncates at a word boundary when one is near, so an SMS does not end mid-word. */
export function truncateSms(text: string, max = NOTIFICATION_SMS_MAX_CHARS): string {
  const trimmed = text.trim();
  if (trimmed.length <= max) return trimmed;
  const cut = trimmed.slice(0, max - 1);
  const boundary = cut.lastIndexOf(" ");
  const kept = boundary > max * 0.6 ? cut.slice(0, boundary) : cut;
  return `${kept.trimEnd()}…`;
}

export async function loadPublishedNotificationEmail(
  content: Pick<ContentDocumentService, "findById" | "listEntriesPage" | "resolve">,
  orgId: string,
  templateId: string,
  locale = "en-US",
): Promise<LoadedNotificationEmail | null> {
  const trimmed = templateId.trim();
  if (!trimmed) return null;

  const usable = (
    entry: Awaited<ReturnType<ContentDocumentService["findById"]>>,
  ): entry is NonNullable<typeof entry> =>
    entry !== null &&
    entry.type === NOTIFICATION_EMAIL_CONTENT_TYPE &&
    entry.status === "published" &&
    entry.environment === "live";

  let row = UUID_PATTERN.test(trimmed) ? await content.findById(orgId, trimmed) : null;
  if (!usable(row)) row = null;

  if (!row) {
    // The fallback walks the ordered live cursor page to the end (created_at DESC, id ASC): findByType
    // had no ORDER BY and capped at 200 rows, so a tenant with a large template library could skip or
    // repeat entries. A preview clone is never eligible even when it shares the key (or its UUID is
    // supplied explicitly).
    const key = normalizeNotificationTemplateKey(trimmed);
    const pageSize = 200;
    let cursor: string | null = null;
    while (row === null) {
      const page = await content.listEntriesPage(orgId, NOTIFICATION_EMAIL_CONTENT_TYPE, {
        limit: pageSize,
        cursor,
      });
      row =
        page.items.find(
          (entry) =>
            entry.environment === "live" &&
            entry.status === "published" &&
            normalizeNotificationTemplateKey(entry.data.template_key) === key,
        ) ?? null;
      if (row !== null || !page.nextCursor) break;
      cursor = page.nextCursor;
    }
  }

  if (row?.status !== "published") {
    return null;
  }

  const resolved = await content.resolve(orgId, NOTIFICATION_EMAIL_CONTENT_TYPE, row.id, locale);
  if (!resolved) return null;

  return parseNotificationEmailEntry(resolved);
}

export async function renderNotificationEmail(
  template: LoadedNotificationEmail,
  variables: Record<string, string>,
): Promise<{ subject: string; html: string; text: string }> {
  const state = enrichNotificationVariables(variables);
  const html = await renderToHtml(template.spec, { state });
  const text = await renderToPlainText(template.spec, { state });
  return { subject: template.subject, html, text };
}

/** Expose `{key}_html` and `{key}_text` when a variable is serialized rich text JSON. */
function enrichNotificationVariables(variables: Record<string, string>): Record<string, string> {
  const state = { ...variables };
  for (const [key, value] of Object.entries(variables)) {
    const doc = parseRichTextFieldValue(value);
    if (!doc) continue;
    const rendered = renderRichTextForEmail(doc);
    state[`${key}_html`] = rendered.html;
    state[`${key}_text`] = rendered.text;
  }
  return state;
}
