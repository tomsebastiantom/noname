import fs from "node:fs";
import path from "node:path";
import { ACTION_PERMISSIONS, PERMISSIONS } from "@noname/auth";
import { adminActionSchemas, adminComponentSchemas, validateCatalogElement } from "@noname/catalog";
import {
  adminIntegrationsSpec,
  adminRequestsSpec,
  adminSessionsSpec,
} from "@noname/layout-defaults/specs";
import { describe, expect, it } from "vitest";

/**
 * UX-REPLAY-02 / UX-INT-03 spec-driven guard: the seed, catalog schema, component source and
 * fr-CA pack stay in lockstep, and neither catalog component fetches on its own.
 */
type SpecElement = {
  id: string;
  type?: string;
  props?: Record<string, unknown>;
};

function specElements(spec: unknown): SpecElement[] {
  const elements = (spec as { elements?: Record<string, Omit<SpecElement, "id">> }).elements;
  return Object.entries(elements ?? {}).map(([id, element]) => ({ id, ...element }));
}

function specElement(spec: unknown, type: string): SpecElement | undefined {
  return specElements(spec).find((element) => element.type === type);
}

function schemaKeys(component: keyof typeof adminComponentSchemas): string[] {
  const schema = adminComponentSchemas[component] as unknown as {
    props: { shape: Record<string, unknown> };
  };
  return Object.keys(schema.props.shape).sort();
}

function panelKeys(component: string): string[] {
  const spec =
    component === "SessionsAdmin"
      ? adminSessionsSpec
      : component === "RequestsAdmin"
        ? adminRequestsSpec
        : adminIntegrationsSpec;
  return Object.keys(specElement(spec, component)?.props ?? {}).sort();
}

const REPLAY_PRIVACY_KEYS = [
  "privacyTitle",
  "privacyDescription",
  "privacyLoadingLabel",
  "privacyInfoLabel",
  "privacyStatusOnLabel",
  "privacyStatusOffLabel",
  "privacySampleTemplate",
  "privacySampleShortTemplate",
  "privacyDisabledMessage",
  "privacyZeroSamplingLocalDevOnlyLabel",
  "privacyZeroSamplingSampleRateLabel",
  "privacyMaskingTitle",
  "privacyMaskAllInputsOnLabel",
  "privacyMaskAllInputsOffLabel",
  "privacyMaskAllInputsOnShortLabel",
  "privacyMaskAllInputsOffShortLabel",
  "privacyPasswordAlwaysLabel",
  "privacyMaskedInputTypesTemplate",
  "privacyUnmaskedInputsNote",
  "privacyTechnicalDetailsLabel",
  "privacyTextMaskingTemplate",
  "privacyCaptureTitle",
  "privacyCaptureDescription",
  "privacyConsentTitle",
  "privacyConfigurationDescription",
  "privacyDntRespectedLabel",
  "privacyDntNotRespectedLabel",
  "privacyGpcRespectedLabel",
  "privacyGpcNotRespectedLabel",
  "privacyBotsExcludedLabel",
  "privacyBotsNotExcludedLabel",
  "privacyRetentionLinkLabel",
  "privacyDialogCloseLabel",
] as const;

const COMMS_TEST_KEYS = [
  "testEmailTitle",
  "testEmailHint",
  "testEmailRecipientLabel",
  "testEmailRecipientPlaceholder",
  "testEmailRecipientRequiredLabel",
  "testEmailRecipientInvalidLabel",
  "testEmailSendLabel",
  "testEmailSendingLabel",
  "testEmailSubject",
  "testEmailBody",
  "testEmailSentMessage",
  "testEmailQueuedMessage",
  "testEmailFailedTemplate",
  "testEmailFailedFallbackMessage",
  "testEmailFailedNoCredentialsMessage",
  "testEmailFailedSmsProviderTemplate",
  "testEmailFailedMissingFromMessage",
  "testEmailFailedSenderUnavailableMessage",
  "testEmailFailedCredentialsUnavailableMessage",
  "testEmailFailedSenderValidationMessage",
  "testEmailFailedSenderSecretMessage",
  "testEmailFailedProviderUnavailableMessage",
  "testEmailRequestRejectedMessage",
  "testEmailUnconfirmedMessage",
  "testEmailProviderNoResponseMessage",
  "testEmailUnconfirmedVerificationMessage",
  "notVerifiedMessage",
  "lastVerifiedStaleMessage",
  "lastVerifiedTemplate",
  "lastVerifiedResultSentLabel",
  "lastVerifiedResultQueuedLabel",
] as const;

/**
 * Parent-failing classification (base 92385470): `[guard]` tests pin structure that already
 * existed on the parent; `[change]` tests assert lane behavior and fail there.
 */
describe("trust admin specs (UX-REPLAY-02, UX-INT-03)", () => {
  it("[guard] validates both seeded panels against the catalogue", () => {
    const failures: string[] = [];
    for (const [key, spec] of [
      ["admin_sessions", adminSessionsSpec],
      ["admin_requests", adminRequestsSpec],
      ["admin_integrations", adminIntegrationsSpec],
    ] as const) {
      for (const element of specElements(spec)) {
        if (!element.type || element.type === "StackBase" || element.type === "MountAction")
          continue;
        const validation = validateCatalogElement({ type: element.type, props: element.props });
        if (!validation.ok) failures.push(`${key}.${element.id}: ${validation.reason}`);
      }
    }
    expect(failures).toEqual([]);
  });

  it("[guard] keeps the seed props and catalog schema keys equal for both panels", () => {
    expect(panelKeys("SessionsAdmin")).toEqual(schemaKeys("SessionsAdmin"));
    expect(panelKeys("RequestsAdmin")).toEqual(schemaKeys("RequestsAdmin"));
    expect(panelKeys("IntegrationsCommsForm")).toEqual(schemaKeys("IntegrationsCommsForm"));
  });

  it("[change] carries every new label in the schema, seed and component source", () => {
    // The privacy copy lives in its own component so the page file stays free of page-level width selectors
    // (page-chrome-ownership). Scan both files: the page renders the trigger, the dialog renders the policy.
    const replaySource = [
      "packages/client/src/admin/components/sessions/SessionsAdmin.tsx",
      "packages/client/src/admin/components/replay/ReplayPrivacy.tsx",
    ]
      .map((file) => fs.readFileSync(path.join(process.cwd(), file), "utf8"))
      .join("\n");
    const commsSource = fs.readFileSync(
      path.join(
        process.cwd(),
        "packages/client/src/admin/components/integrations/IntegrationsCommsForm.tsx",
      ),
      "utf8",
    );
    const replaySchema = schemaKeys("SessionsAdmin");
    const commsSchema = schemaKeys("IntegrationsCommsForm");
    const replayProps = panelKeys("SessionsAdmin");
    const commsProps = panelKeys("IntegrationsCommsForm");

    for (const key of REPLAY_PRIVACY_KEYS) {
      expect(replaySchema, `schema ${key}`).toContain(key);
      expect(replayProps, `seed ${key}`).toContain(key);
      expect(new RegExp(`\\b${key}\\b`).test(replaySource), `source ${key}`).toBe(true);
    }
    for (const key of COMMS_TEST_KEYS) {
      expect(commsSchema, `schema ${key}`).toContain(key);
      expect(commsProps, `seed ${key}`).toContain(key);
      expect(new RegExp(`\\b${key}\\b`).test(commsSource), `source ${key}`).toBe(true);
    }
  });

  it("[guard] does not fetch from either catalog component", () => {
    for (const file of [
      "packages/client/src/admin/components/sessions/SessionsAdmin.tsx",
      "packages/client/src/admin/components/integrations/IntegrationsCommsForm.tsx",
    ]) {
      const source = fs.readFileSync(path.join(process.cwd(), file), "utf8");
      expect(source, file).not.toMatch(/\bfetch\s*\(/);
      expect(source, file).not.toMatch(/\bapiFetch/);
    }
  });

  it("[change] pins the SDK replay defaults the privacy status reports to the init source", () => {
    const sdkIndex = fs.readFileSync(
      path.join(process.cwd(), "packages/browser-sdk/src/index.ts"),
      "utf8",
    );
    const sdkReplay = fs.readFileSync(
      path.join(process.cwd(), "packages/browser-sdk/src/modules/replay.ts"),
      "utf8",
    );
    const policy = fs.readFileSync(
      path.join(process.cwd(), "packages/browser-sdk/src/core/replay-policy.ts"),
      "utf8",
    );
    const clientPolicy = fs.readFileSync(
      path.join(process.cwd(), "packages/client/src/platform/browser-replay-policy.ts"),
      "utf8",
    );

    // The SDK init and recorder read the shared resolver instead of carrying literal defaults.
    expect(sdkIndex).toContain("resolveReplayPrivacyPolicy(options.replay, options.privacy)");
    expect(sdkIndex).toContain("replayPolicy.sampleRate");
    expect(sdkIndex).toContain("replayPolicy.maskAllInputs");
    expect(sdkIndex).toContain("replayPolicy.maxDurationMs");
    expect(sdkIndex).toContain("!replayPolicy.enabled");
    expect(sdkIndex).not.toContain("options.replay?.sampleRate ?? 0.05");
    expect(sdkIndex).not.toContain("options.replay?.maskAllInputs ?? true");
    expect(sdkIndex).not.toContain("options.replay?.maxDurationMs ?? 600_000");
    expect(sdkReplay).toContain("maskTextClass: REPLAY_MASK_TEXT_CLASS");
    expect(sdkReplay).toContain("blockClass: REPLAY_BLOCK_CLASS");
    expect(sdkReplay).toContain("ignoreClass: REPLAY_IGNORE_CLASS");
    expect(sdkReplay).toContain("resolveReplayMaskInputOptions(maskAllInputs)");
    expect(sdkReplay).toContain("maskAllInputs: false");
    expect(sdkReplay).not.toContain('maskTextClass: "noname-mask"');
    expect(policy).toContain("sampleRate: 0.05");
    expect(policy).toContain("maskAllInputs: true");
    expect(policy).toContain("maxDurationMs: 600_000");
    expect(policy).toContain("maskTextClass: REPLAY_MASK_TEXT_CLASS");
    expect(policy).toContain("hidden: true");
    expect(policy).toContain("file: true");
    expect(policy).toContain("maskedInputTypes");
    expect(policy).toContain("zeroSamplingReason");
    expect(policy).toContain("respectDoNotTrack");
    expect(policy).toContain("respectGlobalPrivacyControl");
    // The client sample predicate the privacy status reports is the exact one init passes.
    expect(clientPolicy).toContain("isLocalDevHost()");
    expect(clientPolicy).toContain('zeroSamplingReason: "local-dev-host-only"');
    expect(clientPolicy).toContain("resolveReplayPrivacyPolicy(");
  });

  it("[change] declares the actions and uses the existing comms write authority", () => {
    expect(adminActionSchemas).toHaveProperty("loadSessionsReplayPrivacy");
    expect(adminActionSchemas).toHaveProperty("sendCommsTestEmail");
    expect(adminActionSchemas.sendCommsTestEmail.params.safeParse({}).success).toBe(false);
    expect(
      adminActionSchemas.sendCommsTestEmail.params.safeParse({
        recipient: "not-an-email",
        subject: "Test",
        body: "Test body",
      }).success,
    ).toBe(false);
    expect(
      adminActionSchemas.sendCommsTestEmail.params.safeParse({
        recipient: "owner@example.com",
        subject: "Test",
        body: "Test body",
      }).success,
    ).toBe(true);
    expect(
      adminActionSchemas.sendCommsTestEmail.params.safeParse({
        recipient: "owner@example.com",
      }).success,
    ).toBe(false);
    // A read action needs no mutation capability; the test send reuses integrations:manage.
    expect(ACTION_PERMISSIONS).not.toHaveProperty("loadSessionsReplayPrivacy");
    expect(ACTION_PERMISSIONS.sendCommsTestEmail).toEqual({
      all: [PERMISSIONS.INTEGRATIONS_MANAGE],
    });
  });

  it("[change] ships the fr-CA copy for every new label", () => {
    const pack = JSON.parse(
      fs.readFileSync(
        path.join(
          process.cwd(),
          "packages/seeding/src/profiles/platform/admin-language-packs/fr-CA.json",
        ),
        "utf8",
      ),
    ) as {
      panels: Record<string, Record<string, Record<string, string>>>;
    };
    const replay = pack.panels["admin_panel.admin_sessions"]?.sessionsAdmin ?? {};
    const comms = pack.panels["admin_panel.admin_integrations"]?.integrationsComms ?? {};

    for (const key of REPLAY_PRIVACY_KEYS) {
      expect(replay[key], `fr-CA replay ${key}`).toBeTruthy();
    }
    for (const key of COMMS_TEST_KEYS) {
      expect(comms[key], `fr-CA comms ${key}`).toBeTruthy();
    }
  });
});
