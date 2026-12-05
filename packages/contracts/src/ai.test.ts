import { describe, expect, it } from "vitest";
import {
  aiGenerationRouteTable,
  formPatchSchema,
  formStarterTemplateSchema,
  generatedFormDefinitionSchema,
  generatedFormSchema,
  generateFormRequestSchema,
} from "./ai";

/**
 * The fourth AI target's wire contract (RFC-FORM-004).
 *
 * These are shape tests, not behaviour tests: they pin the two properties the server and the client
 * depend on — a proposal is either a draft definition or a patch (**never** a second document, and
 * never something with a status that could look publishable), and the patch vocabulary is closed.
 */

const FIELD = { key: "email", type: "email" as const, label: "Email", required: true };

const DEFINITION = {
  title: "Pottery class signup",
  fields: [
    { key: "full_name", type: "text", label: "Full name" },
    FIELD,
    {
      key: "experience",
      type: "select",
      label: { en: "Experience level", fr: "Niveau" },
      options: [
        { value: "beginner", label: "Beginner" },
        { value: "advanced", label: "Advanced" },
      ],
    },
  ],
};

const SUMMARY = { fields: 3, required: 1, consent: 0, steps: 0, identifying: true };

describe("generateFormRequestSchema", () => {
  it("accepts a description and a closed context", () => {
    const parsed = generateFormRequestSchema.parse({
      prompt: "signup for our spring pottery class",
      context: {
        fieldTypes: ["text", "email", "select", "consent"],
        locales: ["en", "fr"],
        defaultLocale: "en",
        vertical: "pottery",
        checkoutAvailable: false,
      },
    });

    expect(parsed.prompt).toBe("signup for our spring pottery class");
    expect(parsed.context?.fieldTypes).toContain("email");
  });

  it("accepts a current draft for a regeneration", () => {
    const parsed = generateFormRequestSchema.parse({
      prompt: "also ask about wheels",
      base: DEFINITION,
    });
    expect(parsed.base?.fields).toHaveLength(3);
  });

  it("refuses an empty or oversized description", () => {
    expect(generateFormRequestSchema.safeParse({ prompt: "   " }).success).toBe(false);
    expect(generateFormRequestSchema.safeParse({ prompt: "x".repeat(4001) }).success).toBe(false);
  });

  it("refuses a field type the catalogue does not have", () => {
    const result = generateFormRequestSchema.safeParse({
      prompt: "ask for a video",
      context: { fieldTypes: ["text", "video"] },
    });
    expect(result.success).toBe(false);
  });

  it("bounds the context so a request cannot become a huge prompt", () => {
    const result = generateFormRequestSchema.safeParse({
      prompt: "signup",
      context: { locales: Array.from({ length: 21 }, (_, index) => `l${index}`) },
    });
    expect(result.success).toBe(false);
  });
});

describe("formPatchSchema", () => {
  it("carries every field-level operation the diff emits", () => {
    const parsed = formPatchSchema.parse({
      baseHash: "b".repeat(64),
      operations: [
        { op: "add", index: 1, field: FIELD },
        { op: "remove", key: "old" },
        { op: "rename", from: "email_address", to: "email" },
        { op: "retype", key: "email", field: FIELD },
        { op: "options", key: "experience", options: [{ value: "beginner", label: "Beginner" }] },
        { op: "update", key: "email", field: { ...FIELD, label: "Email address" } },
        { op: "reorder", keys: ["email"] },
        { op: "meta", title: "Pottery", description: null },
        {
          op: "logic",
          steps: [{ key: "one", title: "Step 1", fields: ["email"] }],
          logicTests: [{ name: "all visible", data: {}, expect: { visible: ["email"] } }],
        },
      ],
    });

    expect(parsed.operations.map((operation) => operation.op)).toEqual([
      "add",
      "remove",
      "rename",
      "retype",
      "options",
      "update",
      "reorder",
      "meta",
      "logic",
    ]);
  });

  it("has no operation that could change the operator's settings", () => {
    const result = formPatchSchema.safeParse({
      baseHash: "b".repeat(64),
      operations: [{ op: "settings", settings: { marketing: true } }],
    });
    expect(result.success).toBe(false);
  });

  it("refuses a negative insertion index", () => {
    expect(
      formPatchSchema.safeParse({
        baseHash: "b".repeat(64),
        operations: [{ op: "add", index: -1, field: FIELD }],
      }).success,
    ).toBe(false);
  });
});

describe("generatedFormSchema", () => {
  it("parses a first generation as a draft definition", () => {
    const parsed = generatedFormSchema.parse({
      generationId: "gen-1",
      model: "gpt-test",
      tokens: 42,
      attempts: 1,
      status: "draft",
      mode: "live",
      summary: SUMMARY,
      proposal: { kind: "definition", definition: DEFINITION },
    });

    expect(parsed.proposal.kind).toBe("definition");
    expect(parsed.status).toBe("draft");
  });

  it("parses a regeneration as a patch, with no second document on the wire", () => {
    const parsed = generatedFormSchema.parse({
      generationId: "gen-2",
      model: "gpt-test",
      tokens: 14,
      attempts: 2,
      status: "draft",
      mode: "live",
      summary: SUMMARY,
      proposal: {
        kind: "patch",
        patch: { baseHash: "a".repeat(64), operations: [{ op: "remove", key: "full_name" }] },
      },
    });

    expect(parsed.proposal.kind).toBe("patch");
    expect(Object.keys(parsed.proposal)).toEqual(["kind", "patch"]);
  });

  it("refuses a status other than draft", () => {
    const result = generatedFormSchema.safeParse({
      generationId: "gen-1",
      model: "gpt-test",
      tokens: 0,
      attempts: 1,
      status: "published",
      mode: "live",
      summary: SUMMARY,
      proposal: { kind: "definition", definition: DEFINITION },
    });
    expect(result.success).toBe(false);
  });

  it("refuses more than one retry and an unknown proposal kind", () => {
    const base = {
      generationId: "gen-1",
      model: "gpt-test",
      tokens: 0,
      mode: "live",
      summary: SUMMARY,
      proposal: { kind: "definition", definition: DEFINITION },
    };
    expect(generatedFormSchema.safeParse({ ...base, attempts: 3 }).success).toBe(false);
    expect(
      generatedFormSchema.safeParse({ ...base, attempts: 1, proposal: { kind: "form", id: "x" } })
        .success,
    ).toBe(false);
  });
});

describe("aiGenerationRouteTable", () => {
  it("describes the one route the domain mounts", () => {
    expect(aiGenerationRouteTable.generateForm.method).toBe("POST");
    expect(aiGenerationRouteTable.generateForm.path).toBe("/api/ai/generate-form");
  });

  it("parses the response it describes", () => {
    const payload = {
      generationId: "gen-1",
      model: "gpt-test",
      tokens: 7,
      attempts: 1,
      status: "draft",
      mode: "mock",
      summary: SUMMARY,
      proposal: { kind: "definition", definition: DEFINITION },
    };
    expect(aiGenerationRouteTable.generateForm.response.safeParse(payload).success).toBe(true);
  });
});

describe("generatedFormDefinitionSchema — the model authors the contract, nothing else", () => {
  it("keeps the definition sections a model may write", () => {
    const parsed = generatedFormDefinitionSchema.parse({
      ...DEFINITION,
      steps: [{ key: "one", title: "One", fields: ["email"] }],
    });
    expect(parsed.fields).toHaveLength(3);
    expect(parsed.steps).toHaveLength(1);
  });

  it("drops settings, presentation and logic fixtures from the accepted definition", () => {
    const parsed = generatedFormDefinitionSchema.parse({
      ...DEFINITION,
      settings: { marketing: true, captcha: { provider: "turnstile" }, closeAfter: 10 },
      presentation: { root: "form", elements: {} },
      logicTests: [{ name: "fixture", data: {}, expect: { visible: ["email"] } }],
    });

    expect(parsed).not.toHaveProperty("settings");
    expect(parsed).not.toHaveProperty("presentation");
    expect(parsed).not.toHaveProperty("logicTests");
    // And the keys a model *may* author survive the same parse.
    expect(Object.keys(parsed).sort()).toEqual(["fields", "title"]);
  });
});

describe("generatedFormSchema — the degraded mode is on the wire", () => {
  const payload = {
    generationId: "gen-1",
    model: "mock",
    tokens: 0,
    attempts: 1,
    status: "draft",
    summary: SUMMARY,
    proposal: { kind: "definition", definition: DEFINITION },
  };

  it("requires a mode, so a fabricated draft cannot be silent", () => {
    expect(generatedFormSchema.safeParse({ ...payload, mode: "live" }).success).toBe(true);
    expect(generatedFormSchema.safeParse({ ...payload, mode: "mock" }).success).toBe(true);
    expect(generatedFormSchema.safeParse(payload).success).toBe(false);
    expect(generatedFormSchema.safeParse({ ...payload, mode: "other" }).success).toBe(false);
  });
});

describe("formPatchSchema — bound to the draft it was derived from", () => {
  it("requires a sha256 baseHash and refuses a non-digest", () => {
    expect(formPatchSchema.safeParse({ baseHash: "a".repeat(64), operations: [] }).success).toBe(
      true,
    );
    expect(formPatchSchema.safeParse({ baseHash: "abc", operations: [] }).success).toBe(false);
    expect(formPatchSchema.safeParse({ operations: [] }).success).toBe(false);
  });
});

describe("formStarterTemplateSchema — the A4 fallback is the authoring contract", () => {
  const template = {
    id: "workshop-signup",
    label: "Workshop signup",
    description: "Name, email, a session picker and a consent block.",
    definition: DEFINITION,
  };

  it("accepts a seed whose definition is a generated definition", () => {
    const parsed = formStarterTemplateSchema.parse(template);
    expect(parsed.definition.fields).toHaveLength(3);
    // A template is a *proposal* shape, so it carries exactly what a model may author.
    expect(parsed.definition).not.toHaveProperty("settings");
  });

  it("refuses a template that invented a field type the catalogue does not have", () => {
    const result = formStarterTemplateSchema.safeParse({
      ...template,
      definition: {
        title: "Video ask",
        fields: [{ key: "intro", type: "video", label: "Video introduction" }],
      },
    });
    expect(result.success).toBe(false);
  });

  it("refuses an id or label a surface could not render, and a missing definition", () => {
    expect(formStarterTemplateSchema.safeParse({ ...template, id: "Workshop" }).success).toBe(
      false,
    );
    expect(formStarterTemplateSchema.safeParse({ ...template, label: "" }).success).toBe(false);
    expect(
      formStarterTemplateSchema.safeParse({ ...template, definition: undefined }).success,
    ).toBe(false);
  });

  it("carries no generation identity: a seed was not generated, and must not claim to be", () => {
    const parsed = formStarterTemplateSchema.parse(template);
    expect(parsed).not.toHaveProperty("generationId");
    expect(parsed).not.toHaveProperty("mode");
  });
});
