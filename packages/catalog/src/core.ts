import { z } from "zod";
import { loginFormMessagesSchema, loginViewFieldsSchema } from "./login-form-labels";

/**
 * json-render's field-validation vocabulary (`@json-render/core` `check`) — required / email / url / minLength /
 * maxLength / pattern / min / max / numeric / matches / requiredIf. Kept structural here so the catalog does not
 * depend on the renderer.
 */
export const formChecksSchema = z
  .array(
    z.object({
      type: z.string(),
      message: z.string(),
      args: z.record(z.string(), z.unknown()).optional(),
    }),
  )
  .nullable();

/** Platform core — layout, auth shell, and mount hooks. Every extension uses these. */
export const coreComponentSchemas = {
  GridBase: {
    props: z.object({
      columns: z.number().min(1).max(6).default(3),
      gap: z.number().min(0).default(16),
    }),
    slots: ["default"],
    /**
     * Children flow horizontally by construction: a grid places its cells across columns. The editor asked
     * `type === "GridBase"` to learn this, which made renaming the block a find-and-replace (CAT-07).
     */
    capabilities: { childAxis: "horizontal" as const },
    description: "CSS Grid container for layout",
  },
  StackBase: {
    props: z.object({
      direction: z.enum(["row", "column"]).default("column"),
      gap: z.number().min(0).default(16),
      align: z.enum(["start", "center", "end", "stretch"]).default("stretch"),
    }),
    slots: ["default"],
    /**
     * A stack's axis is *not* fixed — `props.direction` decides it — so it declares the capability as dynamic and the
     * editor reads the prop. Declaring nothing would have pushed the name back into the editor.
     */
    capabilities: { childAxis: "from-props" as const, transparent: true },
    description: "Flexbox stack container",
  },
  TextBase: {
    props: z.object({
      content: z.string(),
      variant: z.enum(["h1", "h2", "h3", "body", "caption"]).default("body"),
      align: z.enum(["left", "center", "right"]).default("left"),
    }),
    capabilities: { propAliases: { text: "content" } as Record<string, string> },
    description: "Text block with variant styles",
  },
  ButtonBase: {
    props: z.object({
      label: z.string(),
      variant: z.enum(["primary", "secondary", "outline"]).default("primary"),
      action: z.string().nullable(),
    }),
    description: "Clickable button that dispatches an action",
  },
  ImageBase: {
    props: z.object({
      src: z.string(),
      alt: z.string().default(""),
      fit: z.enum(["cover", "contain", "fill"]).default("cover"),
      width: z.number().nullable(),
      height: z.number().nullable(),
    }),
    description: "Responsive image with object-fit",
  },
  LoginForm: {
    props: z.object({
      views: loginViewFieldsSchema,
      footerText: z.string().nullable().default(null),
      providers: z.record(z.string(), z.string()).default({}),
      messages: loginFormMessagesSchema,
      redirectPath: z.string().nullable(),
      logoUrl: z.string().url().nullable().default(null),
      showPasswordToggle: z.boolean().default(true),
      providerList: z.array(z.enum(["google", "github", "apple"])).default([]),
    }),
    capabilities: { pageBlock: false, brandingHost: "form" as const },
    description: "Email/password sign-in form (ZITADEL behind the scenes)",
  },
  AuthLayout: {
    props: z.object({
      brandTitle: z.string().nullable().default(null),
      brandSubtitle: z.string().nullable().default(null),
      layout: z.enum(["centered", "split"]).default("centered"),
    }),
    slots: ["default"],
    capabilities: { pageBlock: false, brandingHost: "auth" as const },
    description: "Login page chrome — centered card or split brand panel",
  },
  MountAction: {
    props: z.object({
      action: z.string().min(1),
      params: z.record(z.string(), z.unknown()).nullable().optional(),
    }),
    capabilities: { pageBlock: false, transparent: true },
    description: "Run a catalog action on mount (layout-declared data load)",
  },
  AccountNotificationsInbox: {
    props: z.object({
      title: z.string(),
      description: z.string().nullable(),
      loadingLabel: z.string(),
      forbiddenLabel: z.string(),
      emptyLabel: z.string(),
      refreshLabel: z.string(),
      unreadOnlyLabel: z.string(),
      allLabel: z.string(),
      markReadLabel: z.string(),
      columns: z.object({
        when: z.string(),
        title: z.string(),
        trigger: z.string(),
        status: z.string(),
        actions: z.string(),
      }),
    }),
    description: "Signed-in customer notification inbox at /account/notifications",
  },
  AccountNotificationPrefsForm: {
    props: z.object({
      title: z.string(),
      description: z.string().nullable(),
      signInRequiredDescription: z.string(),
      signInLinkLabel: z.string(),
      loadingLabel: z.string(),
      saveLabel: z.string(),
      savingLabel: z.string(),
      successMessage: z.string(),
      inboxLinkLabel: z.string(),
      channelsSectionTitle: z.string(),
      categoriesSectionTitle: z.string(),
      timezoneSectionTitle: z.string(),
      timezoneLabel: z.string(),
      timezoneHelper: z.string(),
      transactionalNote: z.string(),
      channels: z.object({
        email: z.object({ label: z.string(), helper: z.string() }),
        sms: z.object({ label: z.string(), helper: z.string() }),
        push: z.object({ label: z.string(), helper: z.string() }),
        in_app: z.object({ label: z.string(), helper: z.string() }),
      }),
      categories: z.object({
        marketing: z.object({ label: z.string(), helper: z.string() }),
        operational: z.object({ label: z.string(), helper: z.string() }),
      }),
    }),
    description: "Per-user communication channel preferences at /account/communication-preferences",
  },
  // ---------------------------------------------------------------------------
  // Forms — field blocks + the form session.
  //
  // Field blocks are flat props: copy (`label`, `placeholder`, `helper`) comes from the form document / layout spec,
  // and `value` is bound with `{ $bindState: "/form/<key>" }`. `checks` is the json-render validation vocabulary
  // (required / email / url / minLength / …) derived from the same field definition the server enforces.
  // Blocks that already ship in @json-render/shadcn (Input, Textarea, Select, Checkbox, Radio) are used directly.
  // ---------------------------------------------------------------------------
  FieldPhone: {
    props: z.object({
      name: z.string().min(1),
      label: z.string(),
      required: z.boolean().nullable(),
      placeholder: z.string().nullable(),
      helper: z.string().nullable(),
      autocomplete: z.string().nullable(),
      value: z.string().nullable(),
      checks: formChecksSchema,
    }),
    description: "Phone number input (tel). Bind value with $bindState.",
  },
  FieldUrl: {
    props: z.object({
      name: z.string().min(1),
      label: z.string(),
      required: z.boolean().nullable(),
      placeholder: z.string().nullable(),
      helper: z.string().nullable(),
      value: z.string().nullable(),
      checks: formChecksSchema,
    }),
    description: "URL input (type=url). Bind value with $bindState.",
  },
  FieldDate: {
    props: z.object({
      name: z.string().min(1),
      label: z.string(),
      required: z.boolean().nullable(),
      helper: z.string().nullable(),
      min: z.string().nullable(),
      max: z.string().nullable(),
      value: z.string().nullable(),
      checks: formChecksSchema,
    }),
    description: "Date input (ISO value). Bind value with $bindState.",
  },
  FieldRating: {
    props: z.object({
      name: z.string().min(1),
      label: z.string(),
      required: z.boolean().nullable(),
      helper: z.string().nullable(),
      max: z.number().min(3).max(10),
      value: z.number().nullable(),
    }),
    description: "1..max rating control. Bind value with $bindState.",
  },
  FieldConsent: {
    props: z.object({
      name: z.string().min(1),
      label: z.string(),
      consentVersion: z.string().min(1),
      consentPurpose: z.string().min(1),
      policyHref: z.string().nullable(),
      helper: z.string().nullable(),
      value: z
        .object({ granted: z.boolean(), version: z.string(), at: z.string().optional() })
        .nullable(),
    }),
    description:
      "Consent checkbox that records { granted, version, at }. Bind value with $bindState; never pre-ticked.",
  },
  FieldChoiceGroup: {
    props: z.object({
      name: z.string().min(1),
      label: z.string(),
      required: z.boolean().nullable(),
      helper: z.string().nullable(),
      options: z.array(z.string()).min(2),
      optionValues: z.array(z.string()).nullable(),
      multiple: z.boolean(),
      value: z.union([z.string(), z.array(z.string())]).nullable(),
      checks: formChecksSchema,
    }),
    description:
      "Radio group (multiple=false) or checkbox group (multiple=true). Bind value with $bindState.",
  },
  FieldHoneypot: {
    props: z.object({
      name: z.string().min(1),
      value: z.string().nullable(),
    }),
    description:
      "Invisible anti-spam field. Rendered off-screen and aria-hidden; a filled value marks the submission as spam.",
  },
  FormBlock: {
    props: z.object({
      formSlug: z.string().nullable(),
      /** When true and no slug is given, the page slug is the form slug (`/f/<slug>`). */
      slugFromPath: z.boolean().nullable(),
      submitLabel: z.string(),
      submittingLabel: z.string(),
      successMessage: z.string(),
      errorMessage: z.string(),
      loadingLabel: z.string(),
      unavailableMessage: z.string(),
      closedMessage: z.string(),
      honeypotName: z.string().nullable(),
    }),
    slots: ["default"],
    description:
      "Loads a published form by slug and renders its fields as a real form; submits through the forms.submit capability.",
  },
};

export const coreActionSchemas = {
  loadLoginConfig: {
    params: z.object({
      storeSlug: z.string().min(1),
    }),
    description: "Load org auth provider config for login form",
  },
  navigate: {
    params: z.object({
      path: z.string(),
    }),
    description: "Navigate to a page",
  },
  login: {
    params: z.object({
      email: z.string().email(),
      password: z.string().min(1),
      redirectPath: z.string().optional(),
    }),
    description: "Sign in with email and password",
  },
  logout: {
    description: "Sign out and redirect to login",
  },
  idpLogin: {
    params: z.object({
      provider: z.enum(["google", "github", "apple"]),
      redirectPath: z.string().optional(),
    }),
    description: "Start OAuth sign-in with an external identity provider",
  },
  requestPasswordReset: {
    params: z.object({
      email: z.string().email(),
    }),
    description: "Send password reset email via ZITADEL",
  },
  confirmPasswordReset: {
    params: z.object({
      userId: z.string().min(1),
      verificationCode: z.string().min(1),
      newPassword: z.string().min(8),
    }),
    description: "Confirm password reset with verification code",
  },
  register: {
    params: z.object({
      email: z.string().email(),
      password: z.string().min(8),
      givenName: z.string().optional(),
      familyName: z.string().optional(),
      redirectPath: z.string().optional(),
    }),
    description: "Create a new account in ZITADEL for this org",
  },
  verifyMfa: {
    params: z.object({
      totpCode: z.string().min(1),
      redirectPath: z.string().optional(),
    }),
    description: "Complete sign-in with TOTP after password step",
  },
  confirmMfaEnrollment: {
    params: z.object({
      code: z.string().min(1),
    }),
    description: "Confirm TOTP enrollment with a verification code",
  },
  loadAccountSecuritySession: {
    description: "Load MFA enrollment status for the signed-in user",
  },
  loadNotificationPreferences: {
    description: "Load signed-in user communication preferences",
  },
  loadAccountInbox: {
    params: z
      .object({
        unreadOnly: z.boolean().optional(),
      })
      .optional(),
    description: "Load signed-in customer in-app notification inbox",
  },
  markAccountInboxRead: {
    params: z.object({
      itemId: z.string(),
    }),
    description: "Mark a customer inbox item as read",
  },
  saveNotificationPreferences: {
    params: z.object({
      channels: z.object({
        email: z.boolean(),
        sms: z.boolean(),
        in_app: z.boolean(),
      }),
      categories: z.object({
        marketing: z.boolean(),
        operational: z.boolean(),
      }),
    }),
    description: "Update signed-in user communication preferences",
  },
  loadPublicForm: {
    params: z.object({
      slug: z.string().min(1),
    }),
    description:
      "Load a published form definition + presentation for rendering (anonymous, publishable key)",
  },
  submitForm: {
    params: z.object({
      formId: z.string().min(1),
      formVersion: z.number().int().min(1),
      slug: z.string().min(1).optional(),
      control: z
        .object({
          honeypot: z.string(),
          elapsedMs: z.number().nonnegative(),
          clientKey: z.string().min(1),
        })
        .optional(),
    }),
    description: "Submit the bound form answers (anonymous, publishable key)",
  },
};
