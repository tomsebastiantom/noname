import type { FormDefinitionDto } from "@noname/contracts";
import type { GeneratedFormDto } from "@noname/contracts/ai";
import { formAiLabels } from "@noname/layout-defaults";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FormAiAuthoring } from "./FormAiAuthoring";

/**
 * The A3 surface's copy and controls, rendered to static markup.
 *
 * What is pinned here is what the operator is *told* and what they are *offered*, because that is where
 * RFC-FORM-004's guardrails are user-visible: a `mock` proposal is a sample and has no Apply button, a
 * 503 offers the starter templates instead of a dead end, and every failure prints its code. The
 * behaviour behind the buttons (the calls, the stale refusal, the parsed wire) is covered by
 * `core/actions/forms-admin-ai.test.ts`; this file would not catch a missing handler and does not claim
 * to.
 */

const BASE: FormDefinitionDto = {
  title: "Workshop signup",
  description: null,
  fields: [
    { key: "full_name", type: "text", label: "Full name", required: true },
    { key: "email", type: "email", label: "Email", required: true },
    {
      key: "session",
      type: "select",
      label: "Which session?",
      options: [{ value: "morning", label: "Morning" }],
    },
    {
      key: "consent",
      type: "consent",
      label: "I agree to be contacted.",
      consent: { purpose: "marketing", version: "v1" },
    },
  ],
};

const SUMMARY = { fields: 4, required: 2, consent: 1, steps: 0, identifying: true };

function proposal(overrides: Partial<GeneratedFormDto> = {}): GeneratedFormDto {
  return {
    generationId: "gen-1",
    model: "test-model",
    tokens: 200,
    attempts: 1,
    status: "draft",
    mode: "live",
    summary: SUMMARY,
    proposal: {
      kind: "definition",
      definition: {
        title: "Pottery class signup",
        fields: [
          { key: "full_name", type: "text", label: "Full name" },
          { key: "email", type: "email", label: "Email", required: true },
          {
            key: "consent",
            type: "consent",
            label: "I agree to be contacted by email.",
            consent: { purpose: "marketing", version: "v1" },
          },
        ],
      },
    },
    ...overrides,
  };
}

function render(element: ReactElement): string {
  return renderToStaticMarkup(element);
}

const noop = () => undefined;

describe("FormAiAuthoring — a definition proposal", () => {
  it("offers Apply and lists the generated fields", () => {
    const html = render(
      <FormAiAuthoring
        labels={formAiLabels}
        base={null}
        proposal={proposal()}
        error={null}
        loading={false}
        locales={["en"]}
        onGenerate={noop}
        onApplyDefinition={noop}
        onApplyPatch={noop}
        onCancel={noop}
      />,
    );
    expect(html).toContain("Apply as a new draft");
    expect(html).toContain("New draft “Pottery class signup” — 3 fields");
    expect(html).toContain('data-op="add"');
    expect(html).toContain("email");
    expect(html).not.toContain("data-ai-sample");
    // The banner's facts come from the server's summary, not from the model's text.
    expect(html).toContain("4 fields (2 required)");
  });

  it("is a creation mode: the prompt box asks the question and offers the templates", () => {
    const html = render(
      <FormAiAuthoring
        labels={formAiLabels}
        base={null}
        proposal={null}
        error={null}
        loading={false}
        locales={["en", "fr"]}
        onGenerate={noop}
        onApplyDefinition={noop}
        onApplyPatch={noop}
        onCancel={noop}
      />,
    );
    expect(html).toContain("What do you need to ask?");
    expect(html).toContain("Draft it");
    expect(html).toContain("data-ai-templates");
    expect(html).toContain("Use this template");
    expect(html).toContain("Workshop signup");
    // The tenant's locales are shown as a fact, not an editable copy of the tenant settings.
    expect(html).toContain("en, fr");
  });
});

describe("FormAiAuthoring — a mock proposal is a sample", () => {
  it("labels it, refuses to present it as a draft and opens the template fallback", () => {
    const html = render(
      <FormAiAuthoring
        labels={formAiLabels}
        base={null}
        proposal={proposal({ mode: "mock" })}
        error={null}
        loading={false}
        locales={["en"]}
        onGenerate={noop}
        onApplyDefinition={noop}
        onApplyPatch={noop}
        onCancel={noop}
      />,
    );
    expect(html).toContain("data-ai-sample");
    expect(html).toContain("Sample response");
    expect(html).toContain("not a generated draft");
    // A sample is not a draft and is not saved anywhere: the two claims that would make it read as one.
    expect(html).toContain("A sample is not stored anywhere.");
    expect(html).not.toContain("saved as a draft");
    // The one thing a sample must never get: an Apply button that creates a form.
    expect(html).not.toContain("Apply as a new draft");
    expect(html).toContain("data-ai-templates");
  });
});

describe("FormAiAuthoring — a regeneration diff", () => {
  it("renders the server's field-level edits and applies to the current draft", () => {
    const html = render(
      <FormAiAuthoring
        labels={formAiLabels}
        base={BASE}
        proposal={proposal({
          summary: { fields: 5, required: 2, consent: 1, steps: 0, identifying: true },
          proposal: {
            kind: "patch",
            patch: {
              baseHash: "a".repeat(64),
              operations: [
                {
                  op: "add",
                  index: 3,
                  field: { key: "wheel", type: "checkbox", label: "Left-handed wheel" },
                },
                { op: "remove", key: "full_name" },
                {
                  op: "retype",
                  key: "session",
                  field: { key: "session", type: "text", label: "Which session?" },
                },
              ],
            },
          },
        })}
        error={null}
        loading={false}
        locales={["en"]}
        onGenerate={noop}
        onApplyDefinition={noop}
        onApplyPatch={noop}
        onCancel={noop}
      />,
    );
    expect(html).toContain("Regenerate this draft");
    expect(html).toContain("Propose changes");
    expect(html).toContain("Apply to this draft");
    expect(html).toContain("Changes to “Workshop signup” — 3 edits, 4 fields after applying");
    expect(html).toContain("Left-handed wheel");
    expect(html).toContain("select → text");
    expect(html).toContain("Full name");
  });

  it("surfaces a stale draft and withdraws Apply", () => {
    const html = render(
      <FormAiAuthoring
        labels={formAiLabels}
        base={BASE}
        stale
        proposal={proposal({
          proposal: {
            kind: "patch",
            patch: {
              baseHash: "a".repeat(64),
              operations: [{ op: "remove", key: "full_name" }],
            },
          },
        })}
        error={null}
        loading={false}
        locales={["en"]}
        onGenerate={noop}
        onApplyDefinition={noop}
        onApplyPatch={noop}
        onCancel={noop}
      />,
    );
    expect(html).toContain("data-ai-stale");
    expect(html).toContain("changed after the proposal was generated");
    expect(html).not.toContain("Apply to this draft");
  });
});

describe("FormAiAuthoring — guardrails that are not copy", () => {
  it("does not offer to apply a patch with no draft open", () => {
    // A patch edits a draft; with no draft there is nothing to apply it to, so the button must not exist
    // (its handler used to return silently, which read as a dead click).
    const html = render(
      <FormAiAuthoring
        labels={formAiLabels}
        base={null}
        proposal={proposal({
          proposal: {
            kind: "patch",
            patch: { baseHash: "a".repeat(64), operations: [{ op: "remove", key: "full_name" }] },
          },
        })}
        error={null}
        loading={false}
        locales={["en"]}
        onGenerate={noop}
        onApplyDefinition={noop}
        onApplyPatch={noop}
        onCancel={noop}
      />,
    );
    expect(html).not.toContain("Apply to this draft");
    expect(html).toContain("data-ai-patch-needs-base");
  });

  it("disables Apply while a write is in flight", () => {
    const html = render(
      <FormAiAuthoring
        labels={formAiLabels}
        base={null}
        proposal={proposal()}
        error={null}
        loading
        locales={["en"]}
        onGenerate={noop}
        onApplyDefinition={noop}
        onApplyPatch={noop}
        onCancel={noop}
      />,
    );
    // Two clicks must not be two drafts; the handler sets the same flag.
    expect(html).toMatch(/disabled[^>]*>Apply as a new draft/);
  });

  it("renders the copy from the labels bag, defaults otherwise", () => {
    const html = render(
      <FormAiAuthoring
        base={null}
        proposal={null}
        error={null}
        loading={false}
        locales={["en"]}
        labels={{
          ...formAiLabels,
          aiCreateTitle: "Describe the form",
          aiCreateAction: "Suggest it",
        }}
        onGenerate={noop}
        onApplyDefinition={noop}
        onApplyPatch={noop}
        onCancel={noop}
      />,
    );
    expect(html).toContain("Describe the form");
    expect(html).toContain("Suggest it");
    // A partial override keeps the defaults for everything it did not name.
    expect(html).toContain("What do you need to ask?");
    expect(html).not.toContain("Draft it from a description");
  });
});

describe("FormAiAuthoring — named failures", () => {
  it("prints the code and offers templates when no model is available", () => {
    const html = render(
      <FormAiAuthoring
        labels={formAiLabels}
        base={BASE}
        proposal={null}
        error={{ code: "AI_PROVIDER_UNAVAILABLE", status: 503, message: "no provider" }}
        loading={false}
        locales={["en"]}
        onGenerate={noop}
        onApplyDefinition={noop}
        onApplyPatch={noop}
        onCancel={noop}
      />,
    );
    expect(html).toContain('data-code="AI_PROVIDER_UNAVAILABLE"');
    expect(html).toContain("503");
    expect(html).toContain("No model answered for this tenant");
    // A regeneration must not offer to create a different form: the templates belong to the forms list
    // here, and the panel says so instead of rendering cards that would switch the editor away.
    expect(html).not.toContain('data-ai-templates="true"');
    expect(html).not.toContain("Use this template");
    expect(html).toContain("data-ai-templates-blocked");
  });

  it("prints a rejected description's code without pretending it is an outage", () => {
    const html = render(
      <FormAiAuthoring
        labels={formAiLabels}
        base={BASE}
        proposal={null}
        error={{
          code: "FORM_PROMPT_REJECTED",
          status: 422,
          message: "the description tried to instruct the model",
        }}
        loading={false}
        locales={["en"]}
        onGenerate={noop}
        onApplyDefinition={noop}
        onApplyPatch={noop}
        onCancel={noop}
      />,
    );
    expect(html).toContain("FORM_PROMPT_REJECTED");
    expect(html).not.toContain("No model answered for this tenant");
    // A rejected description is not a provider outage: no "start from a template" excuse for it.
    expect(html).not.toContain("data-ai-templates");
  });
});
