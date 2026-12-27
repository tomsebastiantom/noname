import { z } from "zod";
import { loginFormMessagesSchema, loginViewFieldsSchema } from "./login-form-labels";
import {
  formFieldControlLabelsSchema,
  formFieldFileLabelsSchema,
  formPasswordGateLabelsSchema,
  formPaymentLabelsSchema,
} from "./shared";

const signupViewChrome = {
  title: z.string(),
  description: z.string().nullable(),
};

/**
 * The signup surface's copy, as data (G3).
 *
 * Three of the four views are not a form: "check your email" and "your site is being created" are screens with
 * one action each, and the last one is a sign-in link. They still carry their own title and description, because
 * the platform's tone is not a constant and a hardcoded sentence in a component is copy nobody can edit.
 */
export const signupFormViewFieldsSchema = z.object({
  request: z.object({
    ...signupViewChrome,
    fields: z.object({
      email: z.string(),
      slug: z.string(),
      /** The public site's explicit default language; options are the shared supported registry. */
      defaultLocale: z.string(),
      defaultLocalePlaceholder: z.string(),
      defaultLocaleHint: z.string(),
      defaultLocaleRequired: z.string(),
      slugHint: z.string(),
      submit: z.string(),
      submitting: z.string(),
      slugChecking: z.string(),
      slugAvailable: z.string(),
      slugTaken: z.string(),
      slugReserved: z.string(),
      invalidEmail: z.string(),
      invalidSlug: z.string(),
      invalidLocale: z.string(),
      rateLimited: z.string(),
      superseded: z.string(),
      genericError: z.string(),
      alreadyHaveSite: z.string(),
      signIn: z.string(),
    }),
  }),
  checkEmail: z.object({
    ...signupViewChrome,
    fields: z.object({
      sentTo: z.string(),
      resend: z.string(),
      resending: z.string(),
      resendDone: z.string(),
      back: z.string(),
    }),
  }),
  provisioning: z.object({
    ...signupViewChrome,
    fields: z.object({
      status: z.string(),
      steps: z
        .object({
          directory: z.string(),
          identity: z.string(),
          eval_account: z.string(),
          layouts: z.string(),
          site_locale: z.string(),
          notification_templates: z.string(),
          invite: z.string(),
        })
        // Future step names may carry their own label without a catalog schema change; an absent label is
        // rendered through the component's status fallback rather than a blank row.
        .catchall(z.string()),
      stepDone: z.string(),
      stepPending: z.string(),
      stepFailed: z.string(),
      failedTitle: z.string(),
      failedBody: z.string(),
      retry: z.string(),
      retrying: z.string(),
    }),
  }),
  ready: z.object({
    ...signupViewChrome,
    fields: z.object({
      addressLabel: z.string(),
      cta: z.string(),
      signInHint: z.string(),
    }),
  }),
});

export type SignupFormViewFields = z.infer<typeof signupFormViewFieldsSchema>;

/** Default copy for the layout catalogue. The spec is the source of truth at runtime; this is what it starts as. */
export const DEFAULT_SIGNUP_FORM_VIEWS: SignupFormViewFields = {
  request: {
    title: "Start your site",
    description: "Pick the address your site will live at. We will email you a link to confirm it.",
    fields: {
      email: "Work email",
      slug: "Site address",
      defaultLocale: "Default site language",
      defaultLocalePlaceholder: "Choose a language",
      defaultLocaleHint:
        "The language your public site starts in. You can add more languages later.",
      defaultLocaleRequired: "Choose a default site language.",
      slugHint: "Lowercase letters, numbers and single dashes.",
      submit: "Create my site",
      submitting: "Creating…",
      slugChecking: "Checking availability…",
      slugAvailable: "That address is available.",
      slugTaken: "That address is taken. Try another.",
      slugReserved: "That address is reserved. Try another.",
      invalidEmail: "Enter a valid email address.",
      invalidSlug: "Use lowercase letters, numbers and single dashes, 1–63 characters.",
      invalidLocale: "That site language is not supported. Choose one from the list.",
      rateLimited: "Too many attempts. Wait a minute and try again.",
      superseded: "A newer signup for this address exists. Use the link in the most recent email.",
      genericError: "We could not start your site. Try again in a moment.",
      alreadyHaveSite: "Already have a site?",
      signIn: "Sign in",
    },
  },
  checkEmail: {
    title: "Check your email",
    description: "We sent a confirmation link. Open it to finish creating your site.",
    fields: {
      sentTo: "Sent to {email}",
      resend: "Send it again",
      resending: "Sending…",
      resendDone: "If that address needs a link, a new one is on its way.",
      back: "Use a different address",
    },
  },
  provisioning: {
    title: "Setting up your site",
    description:
      "This takes a moment. You can leave this page — the link in your email always brings you back.",
    fields: {
      status: "Working on it…",
      steps: {
        directory: "Registering your site",
        identity: "Creating your account",
        eval_account: "Preparing your workspace",
        layouts: "Building your first pages",
        site_locale: "Setting your site language",
        notification_templates: "Setting up your notifications",
        invite: "Inviting you as the owner",
      },
      stepDone: "Done",
      stepPending: "Waiting",
      stepFailed: "Failed",
      failedTitle: "We hit a snag",
      failedBody: "Your site was not finished. Nothing was lost — try again.",
      retry: "Try again",
      retrying: "Trying again…",
    },
  },
  ready: {
    title: "Your site is ready",
    description:
      "Sign in with this email address. The first time, use “Forgot password” to set one.",
    fields: {
      addressLabel: "Your site address",
      cta: "Go to my site",
      signInHint: "Use the same email address you signed up with.",
    },
  },
};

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
  /**
   * Self-serve signup (G3): the one public surface a customer without a tenant can use.
   *
   * Every string is a prop, like the login form's: the layout is the copy's source of truth at runtime, so a
   * platform that rebrands its signup edits a document instead of a bundler rebuild. `pageBlock: false` because
   * this is app chrome with a live aggregate runtime, not a block a page builder can drop into a storefront page.
   */
  SignupForm: {
    props: z.object({
      views: signupFormViewFieldsSchema,
      loginHref: z.string().min(1),
      /** Poll cadence for the provisioning screen; bounded so a spec cannot turn it into a hot loop. */
      pollIntervalMs: z.number().min(500).max(30_000).default(2500),
      /** The public suffix rendered after the slug input ("yourname." before, ".example.com" after). */
      slugSuffix: z.string().default(""),
    }),
    capabilities: { pageBlock: false },
    description: "Self-serve signup: request → verify email → provisioning progress → first login",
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
      previousPageLabel: z.string(),
      nextPageLabel: z.string(),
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
      /** Where to link for the full inbox; null on admin My account, which has no inbox route. */
      inboxHref: z.string().nullable(),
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
      triggersSectionTitle: z.string(),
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
      triggers: z.object({
        agentReviewRequested: z.object({ label: z.string(), helper: z.string() }),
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
      label: z.string(),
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
      backLabel: z.string(),
      nextLabel: z.string(),
      submitLabel: z.string(),
      submittingLabel: z.string(),
      successMessage: z.string(),
      errorMessage: z.string(),
      loadingLabel: z.string(),
      unavailableMessage: z.string(),
      closedMessage: z.string(),
      closeWindowLabel: z.string(),
      stepProgressTemplate: z.string(),
      captchaNotice: z.string(),
      errorReloadRequiredTemplate: z.string(),
      honeypotName: z.string().nullable(),
      ...formPasswordGateLabelsSchema.shape,
      ...formFieldFileLabelsSchema.shape,
      ...formPaymentLabelsSchema.shape,
      ...formFieldControlLabelsSchema.shape,
    }),
    slots: ["default"],
    description:
      "Loads a published form by slug and renders its fields as a real form; submits through the forms.submit capability.",
  },
};

export const coreActionSchemas = {
  checkSignupSlug: {
    params: z.object({ slug: z.string().trim().min(1).max(63) }),
    description: "Check whether a public site slug is available for signup",
  },
  requestSignup: {
    params: z.object({
      email: z.string().trim().email(),
      slug: z.string().trim().min(1).max(63),
      /** Canonicalized and registry-checked by the server; the UI only offers supported locales. */
      defaultLocale: z.string().trim().min(2).max(35),
    }),
    description: "Start a self-serve signup and send the verification email",
  },
  verifySignup: {
    params: z.object({ token: z.string().min(1) }),
    description: "Spend the signup verification token and start tenant provisioning",
  },
  loadSignupStatus: {
    params: z.object({ statusToken: z.string().min(1) }),
    description: "Load provisioning progress for a signup",
  },
  retrySignup: {
    params: z.object({ statusToken: z.string().min(1) }),
    description: "Resume a signup whose provisioning failed",
  },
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
        limit: z.number().int().positive().optional(),
      })
      .optional(),
    description: "Load signed-in customer in-app notification inbox",
  },
  nextAccountInboxPage: { description: "Load the next signed-in customer inbox page" },
  previousAccountInboxPage: {
    description: "Return to the previous signed-in customer inbox page",
  },
  reloadAccountInbox: {
    params: z
      .object({
        unreadOnly: z.boolean().optional(),
        limit: z.number().int().positive().optional(),
      })
      .optional(),
    description: "Reload the current signed-in customer inbox page",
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
        push: z.boolean(),
        in_app: z.boolean(),
      }),
      categories: z.object({
        marketing: z.boolean(),
        operational: z.boolean(),
      }),
      triggers: z.record(z.string(), z.object({ enabled: z.boolean() })).optional(),
      timezone: z.string().nullable().optional(),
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
  requestFormUploadTicket: {
    params: z.object({
      formId: z.string().min(1),
      formVersion: z.number().int().min(1),
      fieldKey: z.string().min(1),
      fileName: z.string().min(1),
      mimeType: z.string().min(1),
      bytes: z.number().int().nonnegative(),
      sha256: z.string().min(1),
      clientKey: z.string().optional(),
      nonce: z.string().optional(),
      requestId: z.string().min(1),
    }),
    description:
      "Ask for a single-use form upload ticket and write the grant to state (anonymous, publishable key)",
  },
};
