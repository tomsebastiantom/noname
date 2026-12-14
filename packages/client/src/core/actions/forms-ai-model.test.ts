import type { FormDefinitionDto } from "@noname/contracts";
import {
  formStarterTemplateSchema,
  type GeneratedFormDto,
  generateFormRequestSchema,
} from "@noname/contracts/ai";
import { describe, expect, it } from "vitest";
import {
  applyFormPatchOperations,
  describeProposal,
  FORM_STARTER_TEMPLATES,
  FormPatchApplicationError,
  formPatchCanonical,
  formPatchDigest,
  isApplicableProposal,
  isProviderUnavailable,
  isStalePatch,
} from "./forms-ai-model";

/**
 * B4 A3's client contract: the digest a patch is bound to, the applier that turns a semantic patch into
 * the draft the server validated, the diff the operator reads, and the A4 templates.
 *
 * The three digest expectations are **literals computed by the server's own `formPatchBaseHash`**, not by
 * this module. That is the whole point: the client and the server hash the same canonical string with two
 * crypto runtimes, and the day one copy drifts the stale guard would either refuse every apply or accept
 * a stale one. A literal here fails for both directions.
 */

const PARITY_A: FormDefinitionDto = {
  title: "Pottery class signup",
  description: null,
  fields: [
    { key: "full_name", type: "text", label: "Full name" },
    { key: "email", type: "email", label: "Email", required: true },
  ],
  settings: {},
  steps: [],
  endings: [],
  computed: [],
  logicTests: [],
};

/** Locale map written in a different insertion order than the server's fixture, and an explicit `undefined`. */
const PARITY_B: FormDefinitionDto = {
  title: "Workshop",
  fields: [
    {
      key: "experience",
      type: "select",
      label: { fr: "Niveau", en: "Experience level" },
      options: [
        { value: "advanced", label: "Advanced" },
        { value: "beginner", label: "Beginner" },
      ],
    },
    { key: "email", type: "email", label: "Email", required: true, helper: undefined },
  ],
};

const PARITY_C: FormDefinitionDto = {
  title: "x",
  fields: [{ key: "email", type: "email", label: "Email" }],
};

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
      options: [
        { value: "morning", label: "Morning" },
        { value: "afternoon", label: "Afternoon" },
      ],
    },
    {
      key: "consent",
      type: "consent",
      label: "I agree to be contacted.",
      consent: { purpose: "marketing", version: "v1" },
    },
  ],
  settings: {},
  steps: [],
  endings: [],
  computed: [],
  logicTests: [],
};

function proposalOf(patch: GeneratedFormDto["proposal"]): GeneratedFormDto {
  return {
    generationId: "gen-1",
    model: "test-model",
    tokens: 120,
    attempts: 1,
    status: "draft",
    mode: "live",
    summary: { fields: 4, required: 2, consent: 1, steps: 0, identifying: true },
    proposal: patch,
  };
}

describe("the canonical digest is the server's", () => {
  it("reproduces formPatchBaseHash for a full definition", async () => {
    // Literal from `formPatchBaseHash(PARITY_A)` in packages/server/src/domains/ai-generation/form-patch.ts.
    await expect(formPatchDigest(PARITY_A)).resolves.toBe(
      "515a62f1b549177e3755ffc1a5ccd1f81369f919da76cdb68671541ada89d598",
    );
  });

  it("sorts object keys and drops undefined, as the server does", async () => {
    // Literal from `formPatchBaseHash(PARITY_B)`; the locale map is written fr-first here.
    await expect(formPatchDigest(PARITY_B)).resolves.toBe(
      "a51d01f29a0296247b96c50b40a149965e9109345d26e655489cb7fc27c5769c",
    );
  });

  it("keeps array order significant, as the server does", async () => {
    // Literal from `formPatchBaseHash(PARITY_C)`.
    await expect(formPatchDigest(PARITY_C)).resolves.toBe(
      "2ae1483ade8f56405e6a4f3d3434e95f72dd8edf63f292ac4630c2e6b4386a26",
    );
  });

  it("is stable across key insertion order on both sides", () => {
    const reordered = Object.fromEntries(Object.entries(PARITY_A).reverse()) as FormDefinitionDto;
    expect(formPatchCanonical(reordered)).toBe(formPatchCanonical(PARITY_A));
  });

  it("detects a draft that moved after the proposal", async () => {
    const patch = { baseHash: (await formPatchDigest(BASE)) as string };
    await expect(isStalePatch(patch, BASE)).resolves.toBe(false);
    const edited: FormDefinitionDto = { ...BASE, title: "Edited after the proposal" };
    await expect(isStalePatch(patch, edited)).resolves.toBe(true);
  });

  it("survives the request contract's parse — the digest the server computes is the client's", async () => {
    // The wire path is `base → JSON → generateFormRequestSchema.parse → formPatchBaseHash`. A future
    // `.default()`, `.trim()` or key rename in the request schema would silently change the canonical
    // bytes and make **every** apply read as stale; pin the round-trip, not just the serializer.
    for (const definition of [PARITY_A, PARITY_B, PARITY_C]) {
      const parsed = generateFormRequestSchema.parse({ prompt: "regenerate", base: definition });
      expect(parsed.base).toBeDefined();
      await expect(formPatchDigest(parsed.base as FormDefinitionDto)).resolves.toBe(
        await formPatchDigest(definition),
      );
    }
  });
});

describe("applyFormPatchOperations", () => {
  it("adds a field at the position the server named", () => {
    const applied = applyFormPatchOperations(BASE, {
      operations: [
        {
          op: "add",
          index: 2,
          field: { key: "experience", type: "text", label: "Experience level" },
        },
      ],
    });
    expect(applied.fields.map((field) => field.key)).toEqual([
      "full_name",
      "email",
      "experience",
      "session",
      "consent",
    ]);
    // The base is not mutated: the panel still holds it while the result is previewed.
    expect(BASE.fields.map((field) => field.key)).not.toContain("experience");
  });

  it("applies remove, rename and retype in order", () => {
    const applied = applyFormPatchOperations(BASE, {
      operations: [
        { op: "rename", from: "session", to: "slot" },
        { op: "retype", key: "slot", field: { key: "slot", type: "text", label: "Slot" } },
        { op: "remove", key: "full_name" },
      ],
    });
    expect(applied.fields.map((field) => field.key)).toEqual(["email", "slot", "consent"]);
    expect(applied.fields[1]).toMatchObject({ type: "text", label: "Slot" });
  });

  it("replaces only the options an `options` operation names", () => {
    const applied = applyFormPatchOperations(BASE, {
      operations: [
        {
          op: "options",
          key: "session",
          options: [{ value: "evening", label: "Evening" }],
        },
      ],
    });
    expect(applied.fields[2]?.options).toEqual([{ value: "evening", label: "Evening" }]);
    expect(applied.fields[2]?.label).toBe("Which session?");
  });

  it("rewrites meta and logic sections without touching the fields", () => {
    const applied = applyFormPatchOperations(BASE, {
      operations: [
        { op: "meta", title: "Spring workshop", description: "Book a place" },
        { op: "logic", steps: [{ key: "s1", title: "When", fields: ["session"] }] },
      ],
    });
    expect(applied.title).toBe("Spring workshop");
    expect(applied.description).toBe("Book a place");
    expect(applied.steps).toHaveLength(1);
    expect(applied.fields).toHaveLength(BASE.fields.length);
  });

  it("reorders only when the operation covers the field set exactly", () => {
    const applied = applyFormPatchOperations(BASE, {
      operations: [{ op: "reorder", keys: ["email", "full_name", "session", "consent"] }],
    });
    expect(applied.fields.map((field) => field.key)).toEqual([
      "email",
      "full_name",
      "session",
      "consent",
    ]);
    expect(() =>
      applyFormPatchOperations(BASE, { operations: [{ op: "reorder", keys: ["email"] }] }),
    ).toThrow(FormPatchApplicationError);
  });

  it("refuses an operation that cannot apply instead of half-applying it", () => {
    expect(() =>
      applyFormPatchOperations(BASE, {
        operations: [
          { op: "remove", key: "full_name" },
          { op: "remove", key: "not_a_field" },
        ],
      }),
    ).toThrow(/'remove' references unknown field 'not_a_field'/);
  });

  it("refuses a duplicate add and a mismatched retype key", () => {
    expect(() =>
      applyFormPatchOperations(BASE, {
        operations: [
          { op: "add", index: 0, field: { key: "email", type: "email", label: "Email" } },
        ],
      }),
    ).toThrow(/duplicates field 'email'/);
    expect(() =>
      applyFormPatchOperations(BASE, {
        operations: [
          { op: "retype", key: "email", field: { key: "phone", type: "phone", label: "Phone" } },
        ],
      }),
    ).toThrow(/does not match 'email'/);
  });

  it("replaces the whole field on `update`, not just the label", () => {
    // `update` is "any other in-place change": the field the server sent *is* the new field. A merge
    // would keep a `helper` or `constraints` the model removed.
    const applied = applyFormPatchOperations(BASE, {
      operations: [
        {
          op: "update",
          key: "email",
          field: { key: "email", type: "email", label: "Work email", required: false },
        },
      ],
    });
    expect(applied.fields[1]).toEqual({
      key: "email",
      type: "email",
      label: "Work email",
      required: false,
    });
  });

  it("refuses a rename onto a key that already exists", () => {
    expect(() =>
      applyFormPatchOperations(BASE, {
        operations: [{ op: "rename", from: "full_name", to: "email" }],
      }),
    ).toThrow(/targets a key that already exists/);
  });

  it("refuses a reorder that names a field which is not there", () => {
    expect(() =>
      applyFormPatchOperations(BASE, {
        operations: [
          { op: "reorder", keys: ["full_name", "email", "session", "consent", "ghost"] },
        ],
      }),
    ).toThrow(/lists 5 keys for 4 fields/);
    expect(() =>
      applyFormPatchOperations(BASE, {
        operations: [{ op: "reorder", keys: ["full_name", "email", "session", "ghost"] }],
      }),
    ).toThrow(/references unknown field 'ghost'/);
  });

  it("reproduces a result produced by the server's own applyFormPatch", () => {
    // `applied` below is the JSON emitted by `applyFormPatch` in
    // packages/server/src/domains/ai-generation/form-patch.ts for exactly these operations, over the
    // same base. The digest fixtures pin the serializer; this pins the *semantics* — operation order,
    // rename/retype/options/update/add/remove/reorder/meta/logic — so the two appliers cannot drift
    // into producing a document the server did not validate.
    const SERVER_BASE: FormDefinitionDto = {
      title: "Workshop signup",
      description: null,
      fields: [
        { key: "full_name", type: "text", label: "Full name", required: true },
        { key: "email", type: "email", label: "Email", required: true },
        {
          key: "session",
          type: "select",
          label: "Which session?",
          options: [
            { value: "morning", label: "Morning" },
            { value: "afternoon", label: "Afternoon" },
          ],
        },
        {
          key: "consent",
          type: "consent",
          label: "I agree to be contacted.",
          consent: { purpose: "marketing", version: "v1" },
        },
      ],
      settings: {},
      steps: [],
      endings: [],
      computed: [],
      logicTests: [],
    };
    const operations = [
      { op: "rename" as const, from: "session", to: "slot" },
      {
        op: "retype" as const,
        key: "slot",
        field: { key: "slot", type: "text" as const, label: "Which slot?" },
      },
      {
        op: "add" as const,
        index: 3,
        field: {
          key: "profile",
          type: "select" as const,
          label: "Profile",
          options: [{ value: "a", label: "A" }],
        },
      },
      { op: "options" as const, key: "profile", options: [{ value: "b", label: "B" }] },
      {
        op: "update" as const,
        key: "full_name",
        field: {
          key: "full_name",
          type: "text" as const,
          label: "Your full name",
          helper: "As it appears on the booking",
        },
      },
      { op: "remove" as const, key: "email" },
      { op: "reorder" as const, keys: ["consent", "full_name", "slot", "profile"] },
      { op: "meta" as const, title: "Spring workshop signup", description: "Book a place." },
      {
        op: "logic" as const,
        steps: [{ key: "s1", title: "Booking", fields: ["full_name", "slot"] }],
      },
    ];

    expect(applyFormPatchOperations(SERVER_BASE, { operations })).toEqual({
      title: "Spring workshop signup",
      description: "Book a place.",
      fields: [
        {
          key: "consent",
          type: "consent",
          label: "I agree to be contacted.",
          consent: { purpose: "marketing", version: "v1" },
        },
        {
          key: "full_name",
          type: "text",
          label: "Your full name",
          helper: "As it appears on the booking",
        },
        { key: "slot", type: "text", label: "Which slot?" },
        {
          key: "profile",
          type: "select",
          label: "Profile",
          options: [{ value: "b", label: "B" }],
        },
      ],
      settings: {},
      steps: [{ key: "s1", title: "Booking", fields: ["full_name", "slot"] }],
      endings: [],
      computed: [],
      logicTests: [],
    });
  });

  it("names the failure with the code the surface shows", () => {
    try {
      applyFormPatchOperations(BASE, { operations: [{ op: "remove", key: "nope" }] });
      throw new Error("expected a refusal");
    } catch (error) {
      expect(error).toBeInstanceOf(FormPatchApplicationError);
      expect((error as FormPatchApplicationError).code).toBe("FORM_PATCH_INVALID");
    }
  });
});

describe("describeProposal", () => {
  it("lists every generated field as an add, with its type and required flag", () => {
    const diff = describeProposal(
      proposalOf({
        kind: "definition",
        definition: {
          title: "Pottery class",
          fields: [
            { key: "full_name", type: "text", label: "Full name" },
            { key: "email", type: "email", label: "Email", required: true },
            {
              key: "consent",
              type: "consent",
              label: "I agree to be contacted.",
              consent: { purpose: "marketing", version: "v1" },
            },
          ],
        },
      }),
      null,
    );
    expect(diff.kind).toBe("definition");
    expect(diff.fieldCount).toBe(3);
    expect(diff.entries.map((entry) => entry.op)).toEqual(["add", "add", "add"]);
    expect(diff.entries[0]?.detail).toEqual({
      kind: "field",
      field: { label: "Full name", type: "text", required: false, consent: false },
    });
    expect(diff.entries[1]?.detail).toEqual({
      kind: "field",
      field: { label: "Email", type: "email", required: true, consent: false },
    });
    expect(diff.entries[2]?.detail).toEqual({
      kind: "field",
      field: {
        label: "I agree to be contacted.",
        type: "consent",
        required: false,
        consent: true,
      },
    });
  });

  it("renders a regeneration as the server's own edits, with before → after", () => {
    const diff = describeProposal(
      proposalOf({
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
            { op: "meta", title: "Spring workshop" },
          ],
        },
      }),
      BASE,
    );
    expect(diff.kind).toBe("patch");
    expect(diff.entries.map((entry) => entry.op)).toEqual(["add", "remove", "retype", "meta"]);
    expect(diff.entries[0]?.detail).toEqual({
      kind: "fieldAdded",
      field: { label: "Left-handed wheel", type: "checkbox", required: false, consent: false },
      position: 4,
    });
    expect(diff.entries[1]?.detail).toEqual({
      kind: "fieldRemoved",
      key: "full_name",
      field: { label: "Full name", type: "text", required: true, consent: false },
    });
    expect(diff.entries[2]?.detail).toEqual({
      kind: "fieldRetyped",
      key: "session",
      from: "select",
      to: "text",
      field: { label: "Which session?", type: "select", required: false, consent: false },
    });
    expect(diff.entries[3]?.detail).toEqual({
      kind: "meta",
      changes: [{ field: "title", from: "Workshop signup", to: "Spring workshop" }],
    });
    expect(diff.fieldCount).toBe(4);
  });

  it("still renders the operations when the patch cannot apply", () => {
    // The diff is information; the refusal is the action's job. A diff that threw would replace the
    // explanation with an empty panel.
    const diff = describeProposal(
      proposalOf({
        kind: "patch",
        patch: { baseHash: "a".repeat(64), operations: [{ op: "remove", key: "gone" }] },
      }),
      BASE,
    );
    expect(diff.entries).toHaveLength(1);
    expect(diff.fieldCount).toBe(BASE.fields.length);
    expect(diff.entries[0]?.detail).toEqual({
      kind: "fieldRemoved",
      key: "gone",
      field: null,
    });
  });
});

describe("which proposals may be applied", () => {
  it("refuses a mock sample and accepts a live proposal", () => {
    expect(isApplicableProposal({ mode: "mock" })).toBe(false);
    expect(isApplicableProposal({ mode: "live" })).toBe(true);
    expect(isApplicableProposal(null)).toBe(false);
  });

  it("recognises the one failure with a designed fallback", () => {
    expect(isProviderUnavailable({ code: "AI_PROVIDER_UNAVAILABLE", status: 503 })).toBe(true);
    expect(isProviderUnavailable({ code: "HTTP_503", status: 503 })).toBe(true);
    expect(isProviderUnavailable({ code: "FORM_PROMPT_REJECTED", status: 422 })).toBe(false);
    expect(isProviderUnavailable(null)).toBe(false);
  });
});

describe("the seeded starter templates (A4)", () => {
  it("offers the RFC's 8–12 seeds, each a valid template shape", () => {
    // RFC-FORM-004 §5 asks for 8–12; the band is asserted, not just "some".
    expect(FORM_STARTER_TEMPLATES.length).toBeGreaterThanOrEqual(8);
    expect(FORM_STARTER_TEMPLATES.length).toBeLessThanOrEqual(12);
    const ids = FORM_STARTER_TEMPLATES.map((template) => template.id);
    expect(new Set(ids).size).toBe(FORM_STARTER_TEMPLATES.length);
    for (const template of FORM_STARTER_TEMPLATES) {
      expect(() => formStarterTemplateSchema.parse(template)).not.toThrow();
    }
  });

  it("fails a drift loudly: a mutated seed is refused by the contract", () => {
    // The seeds are parsed at import; this proves the parser is the authority rather than a tautology
    // (re-parsing an already-parsed value would pass for any shape).
    const seed = FORM_STARTER_TEMPLATES[0];
    expect(seed).toBeDefined();
    if (!seed) return;
    const drifted = {
      ...seed,
      definition: {
        ...seed.definition,
        fields: [{ key: "intro", type: "video", label: "Video introduction" }],
      },
    };
    expect(formStarterTemplateSchema.safeParse(drifted).success).toBe(false);
  });

  it("keeps every seed publishable-shaped: an identifying field and a consent block", () => {
    for (const template of FORM_STARTER_TEMPLATES) {
      const types = template.definition.fields.map((field) => field.type);
      expect(types).toContain("consent");
      expect(types.some((type) => type === "email" || type === "phone")).toBe(true);
      const consent = template.definition.fields.find((field) => field.type === "consent");
      expect(consent?.consent?.purpose).toBeTruthy();
    }
  });

  it("carries no distribution decision a model may not author", () => {
    for (const template of FORM_STARTER_TEMPLATES) {
      expect("settings" in template.definition).toBe(false);
      expect("presentation" in template.definition).toBe(false);
      expect("logicTests" in template.definition).toBe(false);
    }
  });

  it("select fields always carry their options", () => {
    for (const template of FORM_STARTER_TEMPLATES) {
      for (const field of template.definition.fields) {
        if (field.type === "select" || field.type === "multiselect") {
          expect(field.options?.length).toBeGreaterThan(0);
        }
      }
    }
  });
});
