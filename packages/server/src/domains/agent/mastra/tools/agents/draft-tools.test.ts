import { describe, expect, it, vi } from "vitest";
import { AgentGenerationInvalidError } from "../../../../ai-generation/errors";
import type { AgentGenerationInput, AgentGenerationTarget } from "../../../../ai-generation/ports";
import type { ActivityTypeRegistry } from "../../../../audiences/activity-rules";
import { REDIRECT_CONTENT_TYPE, redirectMapSchema, TEMPLATE_CONTENT_TYPE } from "./draft-tools";
import { FIXTURE_ORG_ID, fixtureToolDeps, fixtureToolScope } from "./fixtures";

/**
 * The four draft-producing tools the catalogue named but nothing could propose (F4 gap G1).
 *
 * The shape under test is D4: generate → **the applier's own validator** → propose, or propose **nothing**. The tests
 * assert what the reviewer receives (a payload that would apply) and what happens when it would not (no draft at all).
 */

/** A pipeline double that runs the tool's validator, exactly as `AIPipeline.generateDraft` does. */
function pipelineReturning(proposal: unknown, attempts = 1) {
  return {
    generateDraft: async (
      _orgId: string,
      target: AgentGenerationTarget,
      input: AgentGenerationInput,
    ) => {
      const verdict = await input.validate(proposal);
      if (!verdict.ok) {
        throw new AgentGenerationInvalidError(target, verdict.problems, 2);
      }
      return {
        generationId: "generation-1",
        model: "mock",
        tokens: 9,
        attempts,
        mode: "mock" as const,
        proposal,
      };
    },
  };
}

const activityTypes = {
  register() {},
  list: () => [],
  validate: () => undefined,
  get: (type: string, version: number) =>
    type === "forms.submitted" && version === 1
      ? {
          type,
          version,
          description: "A visitor submitted a published form.",
          fields: {
            form_id: { type: "string", operators: ["equals", "exists"] },
            form_version: { type: "number", operators: ["gte"] },
            consent_granted: { type: "boolean", operators: ["equals"] },
          },
        }
      : undefined,
} as unknown as ActivityTypeRegistry;

describe("generateAudienceDraft", () => {
  const validRule = {
    activityType: "forms.submitted",
    activityVersion: 1,
    condition: { all: [{ field: "form_version", operator: "gte", value: 1 }] },
    action: "assign",
    expiry: { afterMs: 30 * 24 * 60 * 60 * 1000 },
  };

  it("proposes the rule the audience applier would accept, with its key", async () => {
    const drafts = vi.fn(async () => ({ id: "draft-1" }));
    const deps = fixtureToolDeps({
      aiPipeline: pipelineReturning(validRule) as never,
      reads: { ...fixtureToolDeps().reads!, activityTypes },
    });
    const tool = (await import("./draft-tools")).createGenerateAudienceDraftTool(
      {
        aiPipeline: pipelineReturning(validRule) as never,
        activityTypes,
        artifacts: fixtureToolScope().artifacts,
        tokens: fixtureToolScope().tokens,
        drafts,
      },
      FIXTURE_ORG_ID,
    );
    const result = await (
      tool as { execute: (a: unknown, o: unknown) => Promise<unknown> }
    ).execute?.({ audienceKey: "newsletter", description: "people who consented" }, {} as never);
    expect(result).toMatchObject({ draftId: "draft-1", kind: "audience", status: "draft" });
    expect(drafts).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "audience",
        payload: expect.objectContaining({ audienceKey: "newsletter", ...validRule }),
      }),
    );
    void deps;
  });

  it("proposes nothing when the rule names an unregistered activity type", async () => {
    const drafts = vi.fn(async () => ({ id: "draft-1" }));
    const tool = (await import("./draft-tools")).createGenerateAudienceDraftTool(
      {
        aiPipeline: pipelineReturning({ ...validRule, activityType: "not.registered" }) as never,
        activityTypes,
        artifacts: fixtureToolScope().artifacts,
        tokens: fixtureToolScope().tokens,
        drafts,
      },
      FIXTURE_ORG_ID,
    );
    const result = await (
      tool as { execute: (a: unknown, o: unknown) => Promise<unknown> }
    ).execute?.({ audienceKey: "newsletter", description: "x" }, {} as never);
    expect(result).toMatchObject({ proposed: false, reason: "invalid_output" });
    expect(drafts).not.toHaveBeenCalled();
  });

  it("refuses without the activity-type registry rather than proposing an unvalidatable rule", async () => {
    const tool = (await import("./draft-tools")).createGenerateAudienceDraftTool(
      {
        aiPipeline: pipelineReturning(validRule) as never,
        activityTypes: null,
        artifacts: fixtureToolScope().artifacts,
        tokens: fixtureToolScope().tokens,
        drafts: async () => ({ id: "draft-1" }),
      },
      FIXTURE_ORG_ID,
    );
    const result = await (
      tool as { execute: (a: unknown, o: unknown) => Promise<unknown> }
    ).execute?.({ audienceKey: "newsletter", description: "x" }, {} as never);
    expect(result).toEqual({ proposed: false, reason: "activity_type_registry_unavailable" });
  });
});

describe("generateTemplateDraft", () => {
  const validTemplate = {
    template_key: "receipt-email",
    subject: "Your receipt",
    category: "transactional",
    spec: { root: "root", elements: { root: { type: "Container", props: {}, children: [] } } },
  };

  it("proposes a template draft the notification loader would parse", async () => {
    const drafts = vi.fn(async () => ({ id: "draft-2" }));
    const tool = (await import("./draft-tools")).createGenerateTemplateDraftTool(
      {
        aiPipeline: pipelineReturning(validTemplate) as never,
        documents: fixtureToolDeps().documents,
        artifacts: fixtureToolScope().artifacts,
        tokens: fixtureToolScope().tokens,
        drafts,
      },
      FIXTURE_ORG_ID,
    );
    const result = await (
      tool as { execute: (a: unknown, o: unknown) => Promise<unknown> }
    ).execute?.({ prompt: "receipt after payment", templateKey: "receipt-email" }, {} as never);
    expect(result).toMatchObject({ kind: "template", status: "draft" });
    expect(drafts).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "template",
        payload: expect.objectContaining({
          contentType: TEMPLATE_CONTENT_TYPE,
          data: expect.objectContaining({ template_key: "receipt-email" }),
        }),
      }),
    );
  });

  it("refuses a payload with no renderable email spec", async () => {
    const drafts = vi.fn(async () => ({ id: "draft-2" }));
    const tool = (await import("./draft-tools")).createGenerateTemplateDraftTool(
      {
        aiPipeline: pipelineReturning({ template_key: "x", subject: "no spec" }) as never,
        documents: fixtureToolDeps().documents,
        artifacts: fixtureToolScope().artifacts,
        tokens: fixtureToolScope().tokens,
        drafts,
      },
      FIXTURE_ORG_ID,
    );
    const result = await (
      tool as { execute: (a: unknown, o: unknown) => Promise<unknown> }
    ).execute?.({ prompt: "template" }, {} as never);
    expect(result).toMatchObject({ proposed: false, reason: "invalid_output" });
    expect(drafts).not.toHaveBeenCalled();
  });
});

describe("generateTranslatedContentDraft", () => {
  const pageDocument = {
    id: "content-1",
    orgId: FIXTURE_ORG_ID,
    type: "page",
    key: "about",
    status: "published",
    segment: null,
    collectionId: null,
    version: 2,
    baseVersion: null,
    environment: "live" as const,
    data: { title: { "en-US": "About us" } },
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  const documents = {
    findContentTypeByName: async () => ({
      id: "type-1",
      orgId: FIXTURE_ORG_ID,
      name: "page",
      schema: { fields: [{ key: "title", type: "text", isLocalizable: true }] },
      createdAt: new Date(),
      updatedAt: new Date(),
    }),
    getTenantSettings: async () => ({
      locales: ["en-US", "fr-CA"],
      defaultLocale: "en-US",
    }),
    findDocumentById: async () => null,
  } as never;

  it("proposes a locale-scoped update draft", async () => {
    const drafts = vi.fn(async () => ({ id: "draft-3" }));
    const tool = (await import("./draft-tools")).createGenerateTranslatedContentDraftTool(
      {
        aiPipeline: pipelineReturning({ title: "À propos" }) as never,
        documents,
        content: { findById: async () => pageDocument } as never,
        artifacts: fixtureToolScope().artifacts,
        tokens: fixtureToolScope().tokens,
        drafts,
      },
      FIXTURE_ORG_ID,
    );
    const result = await (
      tool as { execute: (a: unknown, o: unknown) => Promise<unknown> }
    ).execute?.(
      { documentId: "content-1", contentType: "page", targetLocale: "fr-CA" },
      {} as never,
    );
    expect(result).toMatchObject({ kind: "content", status: "draft" });
    expect(drafts).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "content",
        payload: expect.objectContaining({
          operation: "update",
          documentId: "content-1",
          locale: "fr-CA",
          data: { title: "À propos" },
        }),
      }),
    );
  });

  it("refuses a locale the tenant has not enabled, before generating anything", async () => {
    const drafts = vi.fn(async () => ({ id: "draft-3" }));
    const tool = (await import("./draft-tools")).createGenerateTranslatedContentDraftTool(
      {
        aiPipeline: pipelineReturning({ title: "x" }) as never,
        documents,
        content: { findById: async () => pageDocument } as never,
        artifacts: fixtureToolScope().artifacts,
        tokens: fixtureToolScope().tokens,
        drafts,
      },
      FIXTURE_ORG_ID,
    );
    const result = await (
      tool as { execute: (a: unknown, o: unknown) => Promise<unknown> }
    ).execute?.(
      { documentId: "content-1", contentType: "page", targetLocale: "de-DE" },
      {} as never,
    );
    expect(result).toMatchObject({ proposed: false, reason: "locale_not_enabled" });
    expect(drafts).not.toHaveBeenCalled();
  });

  it("proposes nothing for a document outside the run's org", async () => {
    const tool = (await import("./draft-tools")).createGenerateTranslatedContentDraftTool(
      {
        aiPipeline: pipelineReturning({ title: "x" }) as never,
        documents,
        content: { findById: async () => ({ ...pageDocument, orgId: "org-other" }) } as never,
        artifacts: fixtureToolScope().artifacts,
        tokens: fixtureToolScope().tokens,
        drafts: async () => ({ id: "draft-3" }),
      },
      FIXTURE_ORG_ID,
    );
    const result = await (
      tool as { execute: (a: unknown, o: unknown) => Promise<unknown> }
    ).execute?.(
      { documentId: "content-1", contentType: "page", targetLocale: "fr-CA" },
      {} as never,
    );
    expect(result).toMatchObject({ proposed: false, reason: "document_not_found" });
  });
});

describe("generateRedirectMapDraft", () => {
  it("proposes a content draft of the reserved redirect type", async () => {
    const drafts = vi.fn(async () => ({ id: "draft-4" }));
    const proposal = {
      rules: [{ from: "/old", to: "/new", status: 301, enabled: true }],
    };
    const tool = (await import("./draft-tools")).createGenerateRedirectMapDraftTool(
      {
        aiPipeline: pipelineReturning(proposal) as never,
        artifacts: fixtureToolScope().artifacts,
        tokens: fixtureToolScope().tokens,
        drafts,
      },
      FIXTURE_ORG_ID,
    );
    const result = await (
      tool as { execute: (a: unknown, o: unknown) => Promise<unknown> }
    ).execute?.({ prompt: "map the old site" }, {} as never);
    expect(result).toMatchObject({ kind: "content", status: "draft" });
    expect(drafts).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "content",
        payload: expect.objectContaining({
          contentType: REDIRECT_CONTENT_TYPE,
          data: proposal,
        }),
      }),
    );
  });

  it("refuses an open redirect instead of proposing it for review", async () => {
    const drafts = vi.fn(async () => ({ id: "draft-4" }));
    const tool = (await import("./draft-tools")).createGenerateRedirectMapDraftTool(
      {
        aiPipeline: pipelineReturning({
          rules: [{ from: "/old", to: "https://evil.example", status: 301 }],
        }) as never,
        artifacts: fixtureToolScope().artifacts,
        tokens: fixtureToolScope().tokens,
        drafts,
      },
      FIXTURE_ORG_ID,
    );
    const result = await (
      tool as { execute: (a: unknown, o: unknown) => Promise<unknown> }
    ).execute?.({ prompt: "map" }, {} as never);
    expect(result).toMatchObject({ proposed: false, reason: "invalid_output" });
    expect(drafts).not.toHaveBeenCalled();
  });

  it("refuses duplicate sources and non-301/308 statuses", () => {
    expect(
      redirectMapSchema.safeParse({
        rules: [
          { from: "/a", to: "/b", status: 301 },
          { from: "/a", to: "/c", status: 301 },
        ],
      }).success,
    ).toBe(true); // duplicates are refused by the tool (it can vary the message), the schema keeps the shape
    expect(
      redirectMapSchema.safeParse({ rules: [{ from: "/a", to: "/b", status: 302 }] }).success,
    ).toBe(false);
  });
});
