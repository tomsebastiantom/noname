import type { ContentTypeSchema } from "@noname/documents";
import { emailFrame } from "./email-frame";

/**
 * Platform-owned notification defaults (D-034).
 *
 * These are product defaults, not demo fixtures: a fresh tenant is provisioned with this content type and a
 * published welcome template, and the demo seeder writes the same welcome definition. Keeping the definition
 * here (rather than in the test-only `@noname/fixtures` package or twice in each consumer) is what makes
 * "fresh tenant" and "demo tenant" the same onboarding outcome.
 */

/** The documents content type that stores notification templates. */
export const NOTIFICATION_EMAIL_CONTENT_TYPE = "notification_email";

/** The trigger/template key the Team-invite welcome notification resolves. */
export const WELCOME_NOTIFICATION_TEMPLATE_KEY = "welcome";

/**
 * Canonical notification template key: JS `trim()` + lower-case, matching the documents partial
 * unique index `lower(btrim(data->>'template_key', <JS-trim whitespace set>))`. The SQL expression
 * uses the full ECMAScript trim set (space, tabs/newlines, NBSP and the Unicode space separators),
 * so a legacy `"\twelcome"` row is the same key in the index, the backfill, the ensurer, the loader
 * and the demo seeder. Server loaders, the provisioning ensurer and the seeder all use this one
 * function.
 */
export function normalizeNotificationTemplateKey(value: unknown): string {
  return String(value ?? "")
    .trim()
    .toLowerCase();
}

/**
 * The notification_email content-type schema.
 *
 * `channels` is optional so an existing template without per-channel copy keeps working; the API would
 * otherwise drop in-app title/body/deep links on save.
 */
export const notificationEmailContentType: ContentTypeSchema = {
  fields: [
    {
      key: "template_key",
      type: "text",
      required: true,
      isLocalizable: false,
      label: "Template key",
    },
    { key: "subject", type: "text", required: true, isLocalizable: false, label: "Email subject" },
    {
      key: "spec",
      type: "json",
      required: true,
      isLocalizable: false,
      label: "Email layout (json-render spec)",
    },
    {
      key: "category",
      type: "enum",
      required: false,
      isLocalizable: false,
      label: "Preference category",
      options: ["transactional", "operational", "marketing"],
    },
    {
      key: "channels",
      type: "json",
      required: false,
      isLocalizable: false,
      label: "Per-channel content (in-app, push and SMS copy and deep links)",
    },
  ],
};

/** The welcome email the Team-invite and signup paths render. */
export const welcomeEmailSpec = emailFrame("Welcome", {
  greeting: {
    type: "Text",
    props: { text: { $state: "/name", $fallback: "there" } },
    children: [],
  },
  line2: {
    type: "Text",
    props: { text: { $state: "/storeName", $fallback: "our store" } },
    children: [],
  },
} as const);

/**
 * The published `welcome` template a fresh tenant receives.
 *
 * Kept as data so the server provisioning step and the demo seeding profile write the exact same definition.
 * The template is tenant-editable after provisioning; the provisioning step never overwrites an existing row.
 */
export const welcomeNotificationTemplate = {
  template_key: WELCOME_NOTIFICATION_TEMPLATE_KEY,
  subject: "Welcome",
  spec: welcomeEmailSpec,
  category: "transactional",
} as const;

export type WelcomeNotificationTemplate = typeof welcomeNotificationTemplate;
