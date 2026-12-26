import type { LlmModelDto } from "@noname/contracts";
import { describe, expect, it } from "vitest";
import {
  availableModelChoices,
  credentialStatusText,
  fundingText,
  modelCatalogueView,
  modelSourceText,
  overrideStateText,
  providerKindText,
  providerScopeText,
  providerStatusText,
  usageScopeText,
} from "./llm-admin-model";

const AT = "2026-12-26T10:00:00.000Z";

function model(
  providerId: string,
  modelId: string,
  overrides: Partial<LlmModelDto> = {},
): LlmModelDto {
  return {
    id: `id-${providerId}-${modelId}`,
    providerId,
    modelId,
    displayName: null,
    source: "fetched",
    available: true,
    lastSeenAt: null,
    metadata: {},
    createdAt: AT,
    updatedAt: AT,
    ...overrides,
  };
}

const PROVIDERS = [
  { id: "prov-org", name: "Acme gateway" },
  { id: "prov-plat", name: "OpenAI" },
  { id: "prov-empty", name: "Unused provider" },
];

const FLAT_ENUM_LABELS = {
  providerKindOpenaiCompatibleLabel: "Compatible OpenAI",
  providerKindAnthropicLabel: "Anthropic",
  providerScopePlatformLabel: "Plateforme",
  providerScopeOrgLabel: "Organisation",
  providerStatusActiveLabel: "Actif",
  providerStatusDisabledLabel: "Désactivé",
  fundingPlatformLabel: "Financé par la plateforme",
  fundingTenantLabel: "Financé par l'organisation (BYOK)",
  credentialStatusActiveLabel: "Active",
  credentialStatusDisabledLabel: "Désactivée",
  credentialStatusRevokedLabel: "Révoquée",
  modelSourceFetchedLabel: "Récupéré",
  modelSourceManualLabel: "Manuel",
  overrideStateNoneLabel: "Aucun",
  overrideStateActiveLabel: "Actif",
  overrideStateDisabledLabel: "Désactivé",
  overrideStateExpiredLabel: "Expiré",
  overrideStateTrialExpiredLabel: "Essai expiré",
  usageScopeOrgLabel: "Organisation",
  usageScopeOwnLabel: "Moi uniquement",
};

describe("LLM admin model helpers", () => {
  it("D-041: offers only available catalogue rows and never re-enables disabled ones", () => {
    const choices = availableModelChoices([
      model("prov-org", "gpt-x", { displayName: "GPT X" }),
      model("prov-org", "gpt-disabled", { available: false }),
      model("prov-org", "gpt-manual", { source: "manual" }),
    ]);
    expect(choices.map((entry) => entry.modelId)).toEqual(["gpt-x", "gpt-manual"]);
    expect(choices[0]).toEqual({
      providerId: "prov-org",
      modelId: "gpt-x",
      displayName: "GPT X",
    });
  });

  it("D-042: searches model id, display name and provider name; pages 25 rows", () => {
    const models = Array.from({ length: 30 }, (_, index) =>
      model(index < 25 ? "prov-org" : "prov-plat", `model-${String(index).padStart(2, "0")}`, {
        displayName: index === 7 ? "Friendly Zebra" : `Display ${index}`,
      }),
    );
    const first = modelCatalogueView(models, PROVIDERS, {
      search: "",
      providerFilter: "",
      page: 0,
    });
    expect(first.providersWithModels.map((provider) => provider.id)).toEqual([
      "prov-org",
      "prov-plat",
    ]);
    expect(first.filtered).toHaveLength(30);
    expect(first.pageCount).toBe(2);
    expect(first.visible).toHaveLength(25);
    expect(first.visible[0]?.modelId).toBe("model-00");

    const second = modelCatalogueView(models, PROVIDERS, {
      search: "",
      providerFilter: "",
      page: 1,
    });
    expect(second.page).toBe(1);
    expect(second.visible).toHaveLength(5);
    expect(second.visible[0]?.modelId).toBe("model-25");

    // Search finds rows beyond the first page and matches display name or provider name.
    expect(
      modelCatalogueView(models, PROVIDERS, {
        search: "zebra",
        providerFilter: "",
        page: 0,
      }).filtered.map((entry) => entry.modelId),
    ).toEqual(["model-07"]);
    expect(
      modelCatalogueView(models, PROVIDERS, {
        search: "openai",
        providerFilter: "",
        page: 1,
      }).filtered.map((entry) => entry.modelId),
    ).toEqual(["model-25", "model-26", "model-27", "model-28", "model-29"]);
  });

  it("D-042: filters by provider and resets a vanished provider filter to all providers", () => {
    const models = [
      model("prov-org", "org-model"),
      model("prov-plat", "plat-model"),
      model("prov-plat", "plat-other"),
    ];
    const filtered = modelCatalogueView(models, PROVIDERS, {
      search: "",
      providerFilter: "prov-plat",
      page: 0,
    });
    expect(filtered.providerFilter).toBe("prov-plat");
    expect(filtered.filtered.map((entry) => entry.modelId)).toEqual(["plat-model", "plat-other"]);

    // The selected provider vanished from the reloaded catalogue: the filter resets to all.
    const reloaded = [model("prov-org", "org-model")];
    const reset = modelCatalogueView(reloaded, PROVIDERS, {
      search: "",
      providerFilter: "prov-plat",
      page: 0,
    });
    expect(reset.providerFilter).toBe("");
    expect(reset.filtered.map((entry) => entry.modelId)).toEqual(["org-model"]);
    // A provider with no models is never offered as a filter option.
    expect(reset.providersWithModels.map((provider) => provider.id)).toEqual(["prov-org"]);
  });

  it("D-042: an out-of-range page clamps to the last page and an empty result has one page", () => {
    const models = [model("prov-org", "only-one")];
    expect(
      modelCatalogueView(models, PROVIDERS, { search: "", providerFilter: "", page: 9 }).page,
    ).toBe(0);
    const empty = modelCatalogueView(models, PROVIDERS, {
      search: "no-such-model",
      providerFilter: "",
      page: 3,
    });
    expect(empty.filtered).toEqual([]);
    expect(empty.pageCount).toBe(0);
    expect(empty.page).toBe(0);
    expect(empty.visible).toEqual([]);
  });

  it("D-040: reads every known enum value from the required flattened scalar props", () => {
    expect(providerKindText(FLAT_ENUM_LABELS, "openai_compatible")).toBe("Compatible OpenAI");
    expect(providerKindText(FLAT_ENUM_LABELS, "anthropic")).toBe("Anthropic");
    expect(providerScopeText(FLAT_ENUM_LABELS, "platform")).toBe("Plateforme");
    expect(providerScopeText(FLAT_ENUM_LABELS, "org")).toBe("Organisation");
    expect(providerStatusText(FLAT_ENUM_LABELS, "active")).toBe("Actif");
    expect(providerStatusText(FLAT_ENUM_LABELS, "disabled")).toBe("Désactivé");
    expect(fundingText(FLAT_ENUM_LABELS, "platform")).toBe("Financé par la plateforme");
    expect(fundingText(FLAT_ENUM_LABELS, "tenant")).toBe("Financé par l'organisation (BYOK)");
    expect(credentialStatusText(FLAT_ENUM_LABELS, "active")).toBe("Active");
    expect(credentialStatusText(FLAT_ENUM_LABELS, "disabled")).toBe("Désactivée");
    expect(credentialStatusText(FLAT_ENUM_LABELS, "revoked")).toBe("Révoquée");
    expect(modelSourceText(FLAT_ENUM_LABELS, "fetched")).toBe("Récupéré");
    expect(modelSourceText(FLAT_ENUM_LABELS, "manual")).toBe("Manuel");
    expect(overrideStateText(FLAT_ENUM_LABELS, "none")).toBe("Aucun");
    expect(overrideStateText(FLAT_ENUM_LABELS, "active")).toBe("Actif");
    expect(overrideStateText(FLAT_ENUM_LABELS, "disabled")).toBe("Désactivé");
    expect(overrideStateText(FLAT_ENUM_LABELS, "expired")).toBe("Expiré");
    expect(overrideStateText(FLAT_ENUM_LABELS, "trial_expired")).toBe("Essai expiré");
    expect(usageScopeText(FLAT_ENUM_LABELS, "org")).toBe("Organisation");
    expect(usageScopeText(FLAT_ENUM_LABELS, "own")).toBe("Moi uniquement");
  });

  it("keeps an unknown enum value as the raw value instead of borrowing another member's label", () => {
    expect(providerKindText(FLAT_ENUM_LABELS, "gemini")).toBe("gemini");
    expect(providerScopeText(FLAT_ENUM_LABELS, "vertical")).toBe("vertical");
    expect(providerStatusText(FLAT_ENUM_LABELS, "retired")).toBe("retired");
    expect(fundingText(FLAT_ENUM_LABELS, "grant")).toBe("grant");
    expect(credentialStatusText(FLAT_ENUM_LABELS, "paused")).toBe("paused");
    expect(modelSourceText(FLAT_ENUM_LABELS, "imported")).toBe("imported");
    expect(overrideStateText(FLAT_ENUM_LABELS, "future_state")).toBe("future_state");
    expect(usageScopeText(FLAT_ENUM_LABELS, "team")).toBe("team");
  });

  it("does not fall back to the raw enum for a blank known-enum label (current specs require non-empty copy)", () => {
    expect(
      providerKindText({ ...FLAT_ENUM_LABELS, providerKindAnthropicLabel: "  " }, "anthropic"),
    ).toBe("");
  });
});
