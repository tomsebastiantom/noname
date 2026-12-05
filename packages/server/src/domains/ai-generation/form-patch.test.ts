import type { FormDefinitionDto } from "@noname/contracts";
import { describe, expect, it } from "vitest";
import { DomainError } from "../../kernel/errors/domain-error";
import { applyFormPatch, deriveFormPatch, FormPatchError, formPatchBaseHash } from "./form-patch";

/**
 * The field-level diff (RFC-FORM-004 §3): "a patch the caller can apply, not a second document".
 *
 * The property under test is not "the diff looks plausible" but the round trip: for every change an
 * operator can make, `applyFormPatch(base, deriveFormPatch(base, next))` must reproduce `next`
 * exactly — order included, because a condition may only reference an earlier field, so a silent
 * reorder is a silent semantic change.
 */

const BASE: FormDefinitionDto = {
  title: "Pottery class signup",
  description: "Spring term",
  fields: [
    { key: "full_name", type: "text", label: "Full name", required: true },
    { key: "email", type: "email", label: "Email", required: true },
    {
      key: "experience",
      type: "select",
      label: { en: "Experience level", fr: "Niveau" },
      options: [
        { value: "beginner", label: "Beginner" },
        { value: "advanced", label: "Advanced" },
      ],
    },
    {
      key: "consent",
      type: "consent",
      label: "Email me",
      consent: { purpose: "marketing", version: "1" },
    },
  ],
  settings: { marketing: true },
  steps: [{ key: "one", title: "One", fields: ["full_name", "email", "experience", "consent"] }],
};

function fieldKeys(definition: FormDefinitionDto): string[] {
  return definition.fields.map((field) => field.key);
}

describe("deriveFormPatch", () => {
  it("returns no operation when nothing changed", () => {
    const patch = deriveFormPatch(BASE, structuredClone(BASE));
    expect(patch.operations).toEqual([]);
    expect(applyFormPatch(BASE, patch)).toEqual(BASE);
  });

  it("describes an added field with the index it belongs at (order is semantic)", () => {
    const next = structuredClone(BASE);
    next.fields.splice(2, 0, { key: "session", type: "text", label: "Which session?" });

    const patch = deriveFormPatch(BASE, next);

    expect(patch.operations).toEqual([
      { op: "add", index: 2, field: { key: "session", type: "text", label: "Which session?" } },
    ]);
    expect(fieldKeys(applyFormPatch(BASE, patch))).toEqual([
      "full_name",
      "email",
      "session",
      "experience",
      "consent",
    ]);
  });

  it("describes a removal", () => {
    const next = structuredClone(BASE);
    next.fields = next.fields.filter((field) => field.key !== "experience");

    const patch = deriveFormPatch(BASE, next);

    expect(patch.operations).toEqual([{ op: "remove", key: "experience" }]);
    expect(applyFormPatch(BASE, patch).fields).toEqual(next.fields);
  });

  it("describes a rename by identity (same type, same label), not as remove plus add", () => {
    const next = structuredClone(BASE);
    next.fields[1] = { ...next.fields[1], key: "email_address" } as (typeof next.fields)[number];

    const patch = deriveFormPatch(BASE, next);

    expect(patch.operations).toEqual([{ op: "rename", from: "email", to: "email_address" }]);
    expect(applyFormPatch(BASE, patch).fields).toEqual(next.fields);
  });

  it("describes an options change without replacing the field's label", () => {
    const next = structuredClone(BASE);
    next.fields[2] = {
      ...next.fields[2],
      options: [
        { value: "beginner", label: "Beginner" },
        { value: "advanced", label: "Advanced" },
        { value: "wheel", label: "Left-handed wheel" },
      ],
    } as (typeof next.fields)[number];

    const patch = deriveFormPatch(BASE, next);

    expect(patch.operations).toEqual([
      {
        op: "options",
        key: "experience",
        options: [
          { value: "beginner", label: "Beginner" },
          { value: "advanced", label: "Advanced" },
          { value: "wheel", label: "Left-handed wheel" },
        ],
      },
    ]);
    expect(applyFormPatch(BASE, patch).fields).toEqual(next.fields);
  });

  it("describes a type change as a retype that carries the whole field", () => {
    const next = structuredClone(BASE);
    next.fields[0] = { key: "full_name", type: "longText", label: "Full name" };

    const patch = deriveFormPatch(BASE, next);

    expect(patch.operations).toEqual([
      {
        op: "retype",
        key: "full_name",
        field: { key: "full_name", type: "longText", label: "Full name" },
      },
    ]);
    expect(applyFormPatch(BASE, patch).fields).toEqual(next.fields);
  });

  it("describes a label, required or helper change as an update", () => {
    const next = structuredClone(BASE);
    next.fields[0] = {
      ...next.fields[0],
      label: "Your full name",
      required: false,
      helper: "As on your ID",
    } as (typeof next.fields)[number];

    const patch = deriveFormPatch(BASE, next);

    expect(patch.operations.map((operation) => operation.op)).toEqual(["update"]);
    expect(applyFormPatch(BASE, patch).fields[0]).toEqual(next.fields[0]);
  });

  it("reorders when the model moved fields, because an earlier field is what a condition may read", () => {
    const next = structuredClone(BASE);
    next.fields = [next.fields[1], next.fields[0], next.fields[2], next.fields[3]].filter(
      (field): field is NonNullable<typeof field> => field !== undefined,
    );

    const patch = deriveFormPatch(BASE, next);

    expect(patch.operations).toEqual([
      { op: "reorder", keys: ["email", "full_name", "experience", "consent"] },
    ]);
    expect(fieldKeys(applyFormPatch(BASE, patch))).toEqual(fieldKeys(next));
  });

  it("carries a title change and the logic sections the new field set needs", () => {
    const next = structuredClone(BASE);
    next.title = "Pottery class signup — spring";
    next.steps = [
      { key: "one", title: "One", fields: ["full_name", "email"] },
      { key: "two", title: "Two", fields: ["experience", "consent"] },
    ];

    const patch = deriveFormPatch(BASE, next);

    expect(patch.operations).toEqual([
      { op: "meta", title: "Pottery class signup — spring" },
      { op: "logic", steps: next.steps },
    ]);
    expect(applyFormPatch(BASE, patch).steps).toEqual(next.steps);
  });

  it("never patches settings: a regeneration may not change the operator's distribution rules", () => {
    const next = structuredClone(BASE);
    next.settings = { marketing: false, closeAfter: 10 };
    next.fields[0] = { ...next.fields[0], label: "Your full name" } as (typeof next.fields)[number];

    const patch = deriveFormPatch(BASE, next);

    expect(patch.operations.map((operation) => operation.op)).toEqual(["update"]);
    // The operation list is serializable as-is, so no settings payload can hide in it.
    expect(JSON.stringify(patch)).not.toContain("marketing");
    expect(applyFormPatch(BASE, patch).settings).toEqual(BASE.settings);
  });

  it("reproduces the proposed fields exactly for a combined change", () => {
    const next = structuredClone(BASE);
    next.fields = [
      { key: "full_name", type: "text", label: "Your full name", required: true },
      { key: "email_address", type: "email", label: "Email", required: true },
      { key: "experience", type: "select", label: "Experience level" },
      { key: "session", type: "text", label: "Which session?" },
      {
        key: "consent",
        type: "consent",
        label: "Email me",
        consent: { purpose: "marketing", version: "1" },
      },
    ];

    const patch = deriveFormPatch(BASE, next);
    const applied = applyFormPatch(BASE, patch);

    expect(applied.fields).toEqual(next.fields);
    expect(applied.title).toBe(next.title);
    expect(applied.steps).toEqual(next.steps);
  });
});

describe("applyFormPatch", () => {
  const baseHash = formPatchBaseHash(BASE);

  it("throws rather than half-applying a patch that cannot apply", () => {
    expect(() =>
      applyFormPatch(BASE, { baseHash, operations: [{ op: "remove", key: "nope" }] }),
    ).toThrow(FormPatchError);
    expect(() =>
      applyFormPatch(BASE, {
        baseHash,
        operations: [
          { op: "add", index: 0, field: { key: "email", type: "email", label: "Email" } },
        ],
      }),
    ).toThrow(FormPatchError);
    expect(() =>
      applyFormPatch(BASE, { baseHash, operations: [{ op: "reorder", keys: ["email"] }] }),
    ).toThrow(FormPatchError);
  });

  it("is a DomainError, so a disagreement is a named status rather than a 500", () => {
    const failure = (() => {
      try {
        applyFormPatch(BASE, { baseHash, operations: [{ op: "remove", key: "nope" }] });
        return null;
      } catch (error) {
        return error;
      }
    })();

    expect(failure).toBeInstanceOf(DomainError);
    expect(failure).toMatchObject({ code: "FORM_PATCH_INVALID", httpStatus: 422 });
  });

  it("refuses a patch derived from a different draft", () => {
    const patch = deriveFormPatch(BASE, BASE);
    expect(patch.baseHash).toBe(baseHash);

    const edited: FormDefinitionDto = {
      ...BASE,
      fields: [...BASE.fields, { key: "phone", type: "phone", label: "Phone" }],
    };

    expect(() => applyFormPatch(edited, patch)).toThrow(FormPatchError);
    const failure = (() => {
      try {
        applyFormPatch(edited, patch);
        return null;
      } catch (error) {
        return error;
      }
    })();
    expect(failure).toMatchObject({ code: "FORM_PATCH_STALE", httpStatus: 409 });
  });

  it("refuses an insertion past the end instead of clamping it", () => {
    expect(() =>
      applyFormPatch(BASE, {
        baseHash,
        operations: [
          {
            op: "add",
            index: BASE.fields.length + 1,
            field: { key: "x", type: "text", label: "X" },
          },
        ],
      }),
    ).toThrow(/past the end/);
  });

  it("refuses an operation it does not know, rather than treating it as a no-op", () => {
    expect(() =>
      applyFormPatch(BASE, {
        baseHash,
        operations: [{ op: "settings", settings: {} } as never],
      }),
    ).toThrow(/unknown patch operation/);
  });

  it("clears logic tests when the operation says so", () => {
    const withFixture: FormDefinitionDto = {
      ...BASE,
      logicTests: [
        {
          name: "all visible",
          data: {},
          expect: { visible: ["full_name", "email", "experience", "consent"] },
        },
      ],
    };
    const patch = deriveFormPatch(withFixture, { ...withFixture, logicTests: [] });

    expect(patch.operations).toEqual([{ op: "logic", logicTests: [] }]);
    expect(applyFormPatch(withFixture, patch).logicTests).toEqual([]);
  });

  it("applies operations in array order", () => {
    const patch = {
      baseHash,
      operations: [
        { op: "rename" as const, from: "experience", to: "level" },
        { op: "options" as const, key: "level", options: [{ value: "any", label: "Any" }] },
      ],
    };

    expect(applyFormPatch(BASE, patch).fields[2]).toEqual({
      key: "level",
      type: "select",
      label: { en: "Experience level", fr: "Niveau" },
      options: [{ value: "any", label: "Any" }],
    });
  });
});
