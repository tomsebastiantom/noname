import { describe, expect, it } from "vitest";
import {
  siteLocaleSettingsDtoSchema,
  siteLocaleSettingsUpdateSchema,
  tenantSettingsDtoSchema,
} from "./documents";
import {
  platformInviteResultSchema,
  platformRouteTable,
  platformTenantCreateRequestSchema,
  platformTenantCreateResultSchema,
  provisioningRecordSchema,
  provisioningStepSchema,
} from "./platform";
import {
  canonicalSiteLocale,
  isSupportedSiteLocale,
  SITE_LOCALES,
  SUPPORTED_SITE_LOCALE_TAGS,
  siteLocaleAutonym,
  siteLocaleTagSchema,
} from "./site-locales";
import {
  SIGNUP_PROVISIONING_STEP_NAMES,
  SIGNUP_STATUSES,
  signupProvisioningStepSchema,
  signupRequestSchema,
  signupStatusResultSchema,
  signupVerifyResultSchema,
} from "./tenant";

describe("supported site-locale registry", () => {
  it("is the ordered 13-entry curated list with unique canonical tags and explicit autonyms", () => {
    expect(SITE_LOCALES).toHaveLength(13);
    expect(SITE_LOCALES.map((entry) => entry.tag)).toEqual([
      "en-US",
      "en-GB",
      "fr-CA",
      "fr-FR",
      "de-DE",
      "es-ES",
      "es-MX",
      "it-IT",
      "pt-BR",
      "pt-PT",
      "nl-NL",
      "ja-JP",
      "zh-Hans-CN",
    ]);
    expect(new Set(SUPPORTED_SITE_LOCALE_TAGS).size).toBe(13);
    expect(SUPPORTED_SITE_LOCALE_TAGS).toEqual(SITE_LOCALES.map((entry) => entry.tag));
    for (const entry of SITE_LOCALES) {
      expect(entry.tag).toBe(Intl.getCanonicalLocales(entry.tag)[0]);
      expect(entry.autonym.trim().length).toBeGreaterThan(0);
    }
  });

  it("canonicalizes and checks support: new choices must be in the registry", () => {
    expect(canonicalSiteLocale("fr-ca")).toBe("fr-CA");
    expect(canonicalSiteLocale("zh-hans-cn")).toBe("zh-Hans-CN");
    expect(canonicalSiteLocale(" EN-us ")).toBe("en-US");
    expect(canonicalSiteLocale("sv-SE")).toBeNull();
    expect(canonicalSiteLocale("en")).toBeNull();
    expect(canonicalSiteLocale("not a locale")).toBeNull();
    expect(canonicalSiteLocale("")).toBeNull();
    expect(canonicalSiteLocale(null)).toBeNull();
    expect(canonicalSiteLocale(42)).toBeNull();
    expect(isSupportedSiteLocale("pt-PT")).toBe(true);
    expect(isSupportedSiteLocale("pt-br")).toBe(true);
    expect(isSupportedSiteLocale("sv-SE")).toBe(false);
    expect(isSupportedSiteLocale("")).toBe(false);
  });

  it("returns registry autonyms and a displayable fallback for a legacy tag", () => {
    expect(siteLocaleAutonym("fr-CA")).toBe("Français (Canada)");
    expect(siteLocaleAutonym("zh-Hans-CN")).toBe("简体中文 (中国)");
    expect(siteLocaleAutonym("ja-jp")).toBe("日本語 (日本)");
    // A legacy stored tag outside the registry still has a human-readable fallback, never empty.
    expect(siteLocaleAutonym("sv-SE").trim().length).toBeGreaterThan(0);
    expect(siteLocaleAutonym(null)).toBe("");
    expect(siteLocaleAutonym("")).toBe("");
  });

  it("validates new wire choices through the strict schema", () => {
    expect(siteLocaleTagSchema.parse("fr-ca")).toBe("fr-CA");
    expect(siteLocaleTagSchema.safeParse("sv-SE").success).toBe(false);
    expect(siteLocaleTagSchema.safeParse("en").success).toBe(false);
    expect(siteLocaleTagSchema.safeParse(123).success).toBe(false);
  });
});

describe("signup request contract", () => {
  const valid = { email: "Owner@Example.test", slug: "my-site", defaultLocale: "fr-ca" };

  it("requires an explicit canonical+supported site default and is strict", () => {
    expect(signupRequestSchema.parse(valid)).toEqual({
      email: "Owner@Example.test",
      slug: "my-site",
      defaultLocale: "fr-CA",
    });
    expect(signupRequestSchema.safeParse({ email: "a@b.test", slug: "acme" }).success).toBe(false);
    expect(signupRequestSchema.safeParse({ ...valid, defaultLocale: "sv-SE" }).success).toBe(false);
    expect(signupRequestSchema.safeParse({ ...valid, extra: true }).success).toBe(false);
  });

  it("orders the seven v2 provisioning steps with notification_templates between site_locale and invite", () => {
    expect(SIGNUP_PROVISIONING_STEP_NAMES).toEqual([
      "directory",
      "identity",
      "eval_account",
      "layouts",
      "site_locale",
      "notification_templates",
      "invite",
    ]);
    expect(signupProvisioningStepSchema.parse({ name: "site_locale", status: "done" })).toEqual({
      name: "site_locale",
      status: "done",
    });
  });

  it("keeps the step name open for future names while the status stays closed", () => {
    // Open-enum client tolerance: a future server step name must parse rather than fail the whole status payload.
    expect(
      signupProvisioningStepSchema.parse({ name: "future_step_name", status: "pending" }),
    ).toEqual({ name: "future_step_name", status: "pending" });
    expect(signupProvisioningStepSchema.safeParse({ name: "", status: "pending" }).success).toBe(
      false,
    );
    expect(
      signupProvisioningStepSchema.safeParse({ name: "directory", status: "skipped" }).success,
    ).toBe(false);
  });

  it("parses the legacy six-step default payload and the seven-step v2 payload", () => {
    const legacySteps: Array<{ name: string; status: "done" | "pending" }> = [
      { name: "directory", status: "done" },
      { name: "identity", status: "done" },
      { name: "eval_account", status: "done" },
      { name: "layouts", status: "done" },
      { name: "site_locale", status: "done" },
      { name: "invite", status: "pending" },
    ];
    const base = {
      status: "provisioning" as const,
      slug: "acme",
      loginUrl: "https://acme.example.test/login?redirect=%2Fadmin",
      failure: null,
    };
    // The default (v1) status payload an old server answers and an old/open tab sends: six closed names.
    const legacy = signupStatusResultSchema.parse({ ...base, steps: legacySteps });
    expect(legacy.steps.map((step) => step.name)).toEqual(legacySteps.map((step) => step.name));
    // v2 adds the new step, and a future unknown name in the same payload still parses.
    const extended = signupStatusResultSchema.parse({
      ...base,
      steps: [
        ...legacySteps.slice(0, 5),
        { name: "notification_templates", status: "done" },
        { name: "future_step_name", status: "pending" },
      ],
    });
    expect(extended.steps.map((step) => step.name)).toEqual([
      "directory",
      "identity",
      "eval_account",
      "layouts",
      "site_locale",
      "notification_templates",
      "future_step_name",
    ]);
  });

  it("keeps the verify/status result shapes unchanged", () => {
    expect(SIGNUP_STATUSES).toContain("ready");
    expect(
      signupVerifyResultSchema.parse({
        status: "provisioning",
        slug: "acme",
        statusToken: "token",
        loginUrl: "https://acme.example.test/login?redirect=%2Fadmin",
      }),
    ).toBeTruthy();
    expect(
      signupStatusResultSchema.safeParse({
        status: "provisioning",
        slug: "acme",
        steps: [{ name: "site_locale", status: "pending" }],
        loginUrl: "https://acme.example.test/login?redirect=%2Fadmin",
        failure: null,
      }).success,
    ).toBe(true);
  });
});

describe("platform create and provisioning contracts", () => {
  it("requires slug, supported defaultLocale and idempotencyKey; removes the dead seed flag", () => {
    const parsed = platformTenantCreateRequestSchema.parse({
      slug: "yogastore",
      defaultLocale: "fr-ca",
      idempotencyKey: "idem-12345678",
      inviteeEmail: " owner@example.test ",
    });
    expect(parsed).toEqual({
      slug: "yogastore",
      defaultLocale: "fr-CA",
      idempotencyKey: "idem-12345678",
      inviteeEmail: "owner@example.test",
    });
    expect(
      platformTenantCreateRequestSchema.safeParse({
        slug: "yogastore",
        idempotencyKey: "idem-12345678",
      }).success,
    ).toBe(false);
    expect(
      platformTenantCreateRequestSchema.safeParse({
        slug: "yogastore",
        defaultLocale: "sv-SE",
        idempotencyKey: "idem-12345678",
      }).success,
    ).toBe(false);
    expect(
      platformTenantCreateRequestSchema.safeParse({
        slug: "yogastore",
        defaultLocale: "en-US",
        idempotencyKey: "idem-12345678",
        seed: true,
      }).success,
    ).toBe(false);
    expect(
      platformTenantCreateRequestSchema.safeParse({
        slug: "yogastore",
        defaultLocale: "en-US",
        idempotencyKey: "idem-12345678",
        inviteeEmail: "not-an-email",
      }).success,
    ).toBe(false);
  });

  it("types provisioning steps as step objects, never a string map", () => {
    const step = { status: "done", at: "2026-12-24T00:00:00.000Z", detail: { userId: "u-1" } };
    expect(provisioningStepSchema.parse(step)).toEqual(step);
    const record = {
      orgId: "org-1",
      slug: "yogastore",
      idempotencyKey: "idem-12345678",
      state: "ready",
      steps: { directory: { status: "done" }, site_locale: { status: "done" } },
      defaultLocale: "fr-CA",
      requestedBy: "operator-1",
      attempts: 1,
      lastError: null,
      createdAt: "2026-12-24T00:00:00.000Z",
      updatedAt: "2026-12-24T00:00:01.000Z",
      finishedAt: "2026-12-24T00:00:01.000Z",
    };
    expect(provisioningRecordSchema.parse(record)).toMatchObject({
      steps: { directory: { status: "done" }, site_locale: { status: "done" } },
      defaultLocale: "fr-CA",
    });
    expect(
      provisioningRecordSchema.safeParse({ ...record, steps: { directory: "done" } }).success,
    ).toBe(false);
  });

  it("pins the create and invite route responses to the typed result shapes", () => {
    expect(platformRouteTable.createTenant.response).toBe(platformTenantCreateResultSchema);
    expect(platformRouteTable.invite.response).toBe(platformInviteResultSchema);

    const result = platformTenantCreateResultSchema.parse({
      orgId: "org-1",
      state: "pending",
      steps: { directory: { status: "pending" } },
      invite: {
        email: "owner@example.test",
        status: "invited",
        userId: "u-1",
        emailQueued: true,
      },
    });
    expect(result.invite?.status).toBe("invited");
    expect(result.invite?.emailQueued).toBe(true);
    expect(
      platformTenantCreateResultSchema.safeParse({
        orgId: "org-1",
        state: "pending",
        steps: { directory: "pending" },
      }).success,
    ).toBe(false);
    expect(
      platformInviteResultSchema.safeParse({ email: "a@b.test", status: "done" }).success,
    ).toBe(false);
    expect(platformInviteResultSchema.parse({ email: "a@b.test", status: "failed" })).toEqual({
      email: "a@b.test",
      status: "failed",
    });
    // The old `emailDelivered` field is gone: a payload still carrying it does not get a delivery claim back.
    const legacy = platformInviteResultSchema.parse({
      email: "a@b.test",
      status: "invited",
      emailDelivered: true,
    });
    expect(legacy).not.toHaveProperty("emailDelivered");
    expect(legacy).not.toHaveProperty("emailQueued");
  });
});

describe("locale settings contracts", () => {
  const baseSettings = {
    id: null,
    orgId: "org-1",
    slug: null,
    locales: [] as string[],
    defaultLocale: null as string | null,
    missingLocalePolicy: "not_found" as const,
    seo: {},
    integrations: {},
    auth: { providers: [], idpIds: {}, allowPassword: true },
    branding: {},
    extensions: [],
    publishableKey: null,
  };

  it("accepts an unconfigured tenant settings read (null default, empty locales)", () => {
    expect(tenantSettingsDtoSchema.safeParse(baseSettings).success).toBe(true);
  });

  it("reports an unconfigured locale registry with defaultLocale null", () => {
    expect(
      siteLocaleSettingsDtoSchema.parse({
        locales: [],
        defaultLocale: null,
        missingLocalePolicy: "not_found",
      }),
    ).toMatchObject({ locales: [], defaultLocale: null });
  });

  it("accepts optional defaultLocale for initial-set in the strict update schema", () => {
    expect(
      siteLocaleSettingsUpdateSchema.parse({
        locales: ["fr-CA"],
        defaultLocale: "fr-CA",
        missingLocalePolicy: "not_found",
      }),
    ).toEqual({ locales: ["fr-CA"], defaultLocale: "fr-CA", missingLocalePolicy: "not_found" });
    expect(siteLocaleSettingsUpdateSchema.parse({ locales: ["en-US"] })).toEqual({
      locales: ["en-US"],
    });
    expect(
      siteLocaleSettingsUpdateSchema.safeParse({ locales: ["en-US"], orgId: "org-2" }).success,
    ).toBe(false);
  });

  it("accepts an optional slug only as an initial-set repair field and still rejects unknown keys", () => {
    expect(
      siteLocaleSettingsUpdateSchema.parse({
        locales: ["fr-CA"],
        defaultLocale: "fr-CA",
        slug: "yogastore",
      }),
    ).toEqual({ locales: ["fr-CA"], defaultLocale: "fr-CA", slug: "yogastore" });
    expect(siteLocaleSettingsUpdateSchema.safeParse({ locales: ["en-US"], slug: "" }).success).toBe(
      false,
    );
    expect(
      siteLocaleSettingsUpdateSchema.safeParse({ locales: ["en-US"], slug: "x".repeat(64) })
        .success,
    ).toBe(false);
    expect(
      siteLocaleSettingsUpdateSchema.safeParse({ locales: ["en-US"], orgId: "org-2" }).success,
    ).toBe(false);
  });
});
