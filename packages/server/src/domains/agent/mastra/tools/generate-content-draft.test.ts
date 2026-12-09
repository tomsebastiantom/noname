import type { ContentTypeSchema, DocumentStorage } from "@noname/documents";
import { describe, expect, it, vi } from "vitest";
import { createMockProvider } from "../../../ai-generation/providers";
import { createAIPipeline } from "../../../ai-generation/service";
import { contentValidator, prepareContentWrite } from "../../../documents";
import type { AgentDraftProposal } from "../../draft/ports";
import { createArtifactCollector } from "../artifacts";
import { createTokenAccumulator } from "../context";
import { createGenerateContentDraftTool } from "./generate-content-draft";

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
 * type the mock orchestrate script drafts (`mock-orchestrate.ts`: `contentType: "page"`), and both its fields are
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
  const tool = createGenerateContentDraftTool(
    {
      // The no-credential double, injected so the test does not depend on this machine's provider credentials.
      aiPipeline: createAIPipeline({
        secrets: { resolveLLMProvider: async () => createMockProvider() },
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
  return { tool, proposals, storage };
}

describe("generateContentDraft under the mock provider (OBS-WE-1)", () => {
  it("proposes a draft the content write pipeline accepts", async () => {
    const { tool, proposals, storage } = contentDraftTool();

    const result = await tool.execute?.(
      { prompt: "Create a landing page for the yoga store", contentType: "page" },
      {} as never,
    );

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

    const result = await tool.execute?.(
      { prompt: "Créer une page d'accueil", contentType: "page", locale: "fr-FR" },
      {} as never,
    );

    expect(result).toMatchObject({ status: "draft", locale: "fr-FR" });
    expect(proposals[0]?.payload).toMatchObject({
      locale: "fr-FR",
      data: { title: expect.any(String) },
    });
  });

  it("writes the tenant's default locale when the call names none", async () => {
    const { tool, proposals } = contentDraftTool(fakeStorage({ locale: "fr-FR" }));

    await tool.execute?.({ prompt: "Créer une page", contentType: "page" }, {} as never);

    expect(proposals[0]?.payload).toMatchObject({ locale: "fr-FR" });
  });
});
