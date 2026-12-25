import type { ContentTypeSchema, DocumentStorage } from "@noname/documents";
import { describe, expect, it, vi } from "vitest";
import { AgentGenerationInvalidError, type AIPipeline } from "../../ai-generation";
import type { LLMInput, LLMProvider } from "../../ai-generation/ports";
import { createMockProvider } from "../../ai-generation/providers";
import { createAIPipeline } from "../../ai-generation/service";
import { contentValidator, prepareContentWrite } from "../../documents";
import { createArtifactCollector } from "../artifacts";
import { createGenerateContentDraftHandler } from "../capabilities/definitions/generate-content-draft";
import { createTokenAccumulator } from "../context";
import type { AgentDraftProposal } from "../draft/ports";

/**
 * OBS-WE-1 — a content draft must be proposed in the shape the write path takes.
 *
 * The tool judged a proposal with `contentValidator.validate`, i.e. against the *stored* representation (a
 * localizable field is a locale map), while apply hands the payload to `prepareContentWrite`, which takes flat values
 * plus a locale and refuses a bare map. Under the mock provider the disagreement was visible as
 * `{proposed: false, reason: "invalid_output", problems: ["field 'title' is localizable — expected a locale map", …]}`
 * (walk-e W7 step 2); with a live model it would have been a proposal that validated and then failed on apply.
 *
 * These tests pin both halves: the double's answer is accepted by the same pipeline apply runs, and the payload the
 * tool stores is that payload.
 */

/**
 * The seeded `page` content type (`packages/seeding/src/profiles/platform/demo-content-types.ts`): the only content
 * type the deterministic script drafts (`native/testing/mock-runner.ts`: `contentType: "page"`), and both its fields are
 * localizable. Inlined rather than imported because seeding depends on the server, not the other way round.
 */
const PAGE_SCHEMA: ContentTypeSchema = {
  fields: [
    { key: "title", type: "text", required: true, isLocalizable: true, label: "Title" },
    { key: "body", type: "longText", required: false, isLocalizable: true, label: "Body" },
  ],
};

/** The slice of the documents storage the write pipeline reads. */
function fakeStorage(
  options: { locale?: string } = {},
): Pick<DocumentStorage, "findContentTypeByName" | "getTenantSettings"> {
  return {
    findContentTypeByName: vi.fn(async () => ({ schema: PAGE_SCHEMA })) as never,
    getTenantSettings: vi.fn(async () => ({
      locales: ["en-US", "fr-FR"],
      defaultLocale: options.locale ?? "en-US",
    })) as never,
  };
}

function contentDraftTool(storage = fakeStorage()) {
  const proposals: AgentDraftProposal[] = [];
  const handler = createGenerateContentDraftHandler(
    {
      // The no-credential double, injected so the test does not depend on this host's provider credentials.
      aiPipeline: createAIPipeline({
        provider: createMockProvider(),
      }),
      documents: storage as DocumentStorage,
      artifacts: createArtifactCollector(),
      tokens: createTokenAccumulator(),
      drafts: async (proposal) => {
        proposals.push(proposal);
        return { id: `draft-${proposals.length}` };
      },
    },
    "org-1",
  );
  return { tool: handler, proposals, storage };
}

describe("generateContentDraft under the mock provider (OBS-WE-1)", () => {
  it("proposes a draft the content write pipeline accepts", async () => {
    const { tool, proposals, storage } = contentDraftTool();

    const result = await tool({
      prompt: "Create a landing page for the yoga store",
      contentType: "page",
    });

    // The parent returned `{ proposed: false, reason: "invalid_output", problems: [locale-map errors] }`.
    expect(result).toMatchObject({ status: "draft", kind: "content", contentType: "page" });
    expect(proposals).toHaveLength(1);

    const payload = proposals[0]?.payload as {
      operation: string;
      contentType: string;
      locale?: string;
      data: Record<string, unknown>;
    };
    // Flat values plus the locale they belong to — the shape the human create route sends (`?locale=`), not a map.
    expect(payload).toMatchObject({
      operation: "create",
      contentType: "page",
      locale: "en-US",
      data: { title: expect.any(String), body: expect.any(String) },
    });
    // No invented fields: the double used to add a `slug`, which `page` does not declare and the write would drop.
    expect(Object.keys(payload.data)).toEqual(["title", "body"]);

    // The property that matters: apply runs this exact call, so the proposal the reviewer sees is a write that lands.
    await expect(
      prepareContentWrite(
        storage as DocumentStorage,
        contentValidator,
        "org-1",
        payload.contentType,
        payload.data,
        {
          ...(payload.locale ? { locale: payload.locale } : {}),
          isCreate: true,
        },
      ),
    ).resolves.toMatchObject({
      data: { title: { "en-US": expect.any(String) }, body: { "en-US": expect.any(String) } },
    });
  });

  it("answers in the locale the call asked for, so a per-locale draft validates too", async () => {
    const { tool, proposals } = contentDraftTool();

    const result = await tool({
      prompt: "Créer une page d'accueil",
      contentType: "page",
      locale: "fr-FR",
    });

    expect(result).toMatchObject({ status: "draft", locale: "fr-FR" });
    expect(proposals[0]?.payload).toMatchObject({
      locale: "fr-FR",
      data: { title: expect.any(String) },
    });
  });

  it("writes the tenant's default locale when the call names none", async () => {
    const { tool, proposals } = contentDraftTool(fakeStorage({ locale: "fr-FR" }));

    await tool({ prompt: "Créer une page", contentType: "page" });

    expect(proposals[0]?.payload).toMatchObject({ locale: "fr-FR" });
  });

  it("puts product/auth_provider required fields in the provider request", async () => {
    const cases: Array<{
      contentType: string;
      fields: ContentTypeSchema["fields"];
      proposal: Record<string, unknown>;
      required: string[];
    }> = [
      {
        contentType: "product",
        fields: [
          { key: "productId", type: "text", required: true, isLocalizable: false, label: "ID" },
          { key: "price", type: "number", required: true, isLocalizable: false, label: "Price" },
        ],
        proposal: { productId: "sku-1", price: 12 },
        required: ["productId", "price"],
      },
      {
        contentType: "auth_provider",
        fields: [
          { key: "name", type: "text", required: true, isLocalizable: false, label: "Name" },
          {
            key: "provider_key",
            type: "text",
            required: true,
            isLocalizable: false,
            label: "Provider key",
          },
        ],
        proposal: { name: "Google", provider_key: "google" },
        required: ["name", "provider_key"],
      },
    ];

    for (const entry of cases) {
      const prompts: string[] = [];
      const provider: LLMProvider = {
        kind: "live",
        async generate(req: LLMInput) {
          prompts.push(req.prompt);
          return { response: entry.proposal, model: "scripted", tokens: 2 };
        },
      };
      const aiPipeline = createAIPipeline({
        resolveProvider: async () => provider,
      });
      const storage = {
        findContentTypeByName: vi.fn(async () => ({ schema: { fields: entry.fields } })),
        getTenantSettings: vi.fn(async () => ({ locales: ["en-US"], defaultLocale: "en-US" })),
      };
      const handler = createGenerateContentDraftHandler(
        {
          aiPipeline,
          documents: storage as unknown as DocumentStorage,
          artifacts: createArtifactCollector(),
          tokens: createTokenAccumulator(),
          drafts: vi.fn(async () => ({ id: `draft-${entry.contentType}` })),
        },
        "org-1",
      );

      await expect(
        handler({ prompt: `Create a ${entry.contentType}`, contentType: entry.contentType }),
      ).resolves.toMatchObject({ status: "draft", contentType: entry.contentType });
      expect(prompts).toHaveLength(1);
      for (const key of entry.required) expect(prompts[0]).toContain(`"key":"${key}"`);
      expect(prompts[0]).toContain('"required":true');
      expect(prompts[0]).not.toContain('"label"');
    }
  });

  it("charges the tokens spent on refused attempts to the run", async () => {
    const spent = createTokenAccumulator();
    const aiPipeline: Pick<AIPipeline, "generateDraft"> = {
      async generateDraft() {
        throw new AgentGenerationInvalidError("content", ["field 'price' is required"], 2, 11);
      },
    };
    const handler = createGenerateContentDraftHandler(
      {
        aiPipeline,
        documents: fakeStorage() as unknown as DocumentStorage,
        artifacts: createArtifactCollector(),
        tokens: spent,
        drafts: vi.fn(async () => ({ id: "unused" })),
      },
      "org-1",
    );

    await expect(
      handler({ prompt: "Create a product", contentType: "page" }),
    ).resolves.toMatchObject({
      proposed: false,
      reason: "invalid_output",
      attempts: 2,
      tokens: 11,
      problems: ["field 'price' is required"],
    });
    expect(spent.total()).toBe(11);
  });

  it("refuses an unregistered content type before generating, so no unapplicable draft is proposed (D-029)", async () => {
    // A fresh demo has no page content type. The model once invented `page`, the schema lookup was skipped, and the
    // draft was shown as Valid even though apply's prepareContentWrite rejects an unregistered type.
    const storage = {
      findContentTypeByName: vi.fn(async () => null),
      getTenantSettings: vi.fn(),
    };
    const proposals: AgentDraftProposal[] = [];
    const generateDraft = vi.fn();
    const tokens = createTokenAccumulator();
    const handler = createGenerateContentDraftHandler(
      {
        aiPipeline: { generateDraft } as unknown as Pick<AIPipeline, "generateDraft">,
        documents: storage as unknown as DocumentStorage,
        artifacts: createArtifactCollector(),
        tokens,
        drafts: async (proposal) => {
          proposals.push(proposal);
          return { id: "draft-1" };
        },
      },
      "org-1",
    );

    await expect(handler({ prompt: "Create a page", contentType: "page" })).resolves.toMatchObject({
      proposed: false,
      reason: "invalid_output",
      problems: [expect.stringContaining("'page' is not registered for this tenant")],
    });
    expect(generateDraft).not.toHaveBeenCalled();
    expect(proposals).toHaveLength(0);
    expect(storage.getTenantSettings).not.toHaveBeenCalled();
    expect(tokens.total()).toBe(0);
  });
});
