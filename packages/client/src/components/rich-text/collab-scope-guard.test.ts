import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { mentionsCollabOptIn, shouldEnableCollab } from "./collab-scope";

/**
 * The collab scope rule, guarded where it actually lives.
 *
 * `shouldEnableCollab` proves the predicate. It cannot prove the rule the owner cares about — *"collab must not run in admin, where nobody collaborates"* — because
 * that is a property of **who passes the opt-in**. So the guard below is a rule about files, and it is deliberately **strict**:
 *
 *   a file either may mention `collab` (it implements or relays the opt-in), or it must not mention it at all.
 *
 * "Must not mention it at all" is what makes this hold. The first version matched specific shapes — `collab`, `collab={true}`, `collab={collab}` — and review found
 * four ways past it: a one-line tag (`<Field contentDocumentId={d} collab />`), an object literal (`collab: true` in `React.createElement`), a spread, and a renamed
 * local (`collab={canCollaborate}`). A deny-all-mentions rule has no such shapes to enumerate, and it makes the reviewer's question — "could a surface opt in
 * unnoticed?" — answerable: no, because it would have to name the thing the guard searches for.
 *
 * What it still cannot see, stated rather than implied: a *value* that arrives already-named from elsewhere (a prop called `collaborating` handed to a component
 * that maps it onto `collab` inside an allowed file), and any code generated at build time. Those would need a render-level test; the cost of mounting TipTap in
 * jsdom is not worth it for a shape we do not write today.
 */
const ROOT = resolve(import.meta.dirname, "../../../../..");

/** Files that **implement or relay** the opt-in: the editor, the two field inputs, this rule's own module. */
const MAY_MENTION = new Set([
  "packages/client/src/components/rich-text/RichTextTipTapEditor.tsx",
  "packages/client/src/components/rich-text/collab-scope.ts",
  "packages/client/src/components/rich-text/use-rich-text-collab.ts",
  "packages/client/src/components/content/RichTextFieldInput.tsx",
  "packages/client/src/components/content/content-entry-field-input.tsx",
]);

/** The one surface allowed to *decide* to collaborate. Everything else gets the solo editor. */
const MAY_OPT_IN = "packages/client/src/editor/components/panel/PropsPanel.tsx";

/**
 * Enumerated rather than scanned: the guard's job is to catch a **new** surface opting in, so the list of files it looks at should be exhaustive by construction,
 * not by directory convention. `git grep -l "RichTextFieldInput\\|ContentEntryFieldInput"` produces it; adding a surface means adding it here.
 */
const SURFACES = [
  "packages/client/src/admin/components/content/content-entry-create-form.tsx",
  "packages/client/src/admin/components/content/content-entry-editor.tsx",
  "packages/client/src/components/content/RichTextFieldInput.tsx",
  "packages/client/src/components/content/content-entry-field-input.tsx",
  "packages/client/src/editor/components/panel/PropsPanel.tsx",
];

describe("collab scope rule", () => {
  it("stays off unless the surface opts in, even for a fully addressable field", () => {
    expect(shouldEnableCollab({ contentDocumentId: "doc-1", fieldKey: "description" })).toBe(false);
    expect(
      shouldEnableCollab({ collab: false, contentDocumentId: "doc-1", fieldKey: "description" }),
    ).toBe(false);
  });

  it("opens for the surface that opted in", () => {
    expect(
      shouldEnableCollab({ collab: true, contentDocumentId: "doc-1", fieldKey: "description" }),
    ).toBe(true);
  });

  it("needs a real address: missing or blank id and field keep it off", () => {
    expect(shouldEnableCollab({ collab: true, fieldKey: "description" })).toBe(false);
    expect(
      shouldEnableCollab({ collab: true, contentDocumentId: null, fieldKey: "description" }),
    ).toBe(false);
    expect(shouldEnableCollab({ collab: true, contentDocumentId: "doc-1", fieldKey: " " })).toBe(
      false,
    );
  });

  it("recognises a mention in code but not in prose", () => {
    // The guard is only useful if it sees the shapes a developer would actually write.
    expect(mentionsCollabOptIn("const x = <Field collab />;")).toBe(true);
    expect(mentionsCollabOptIn("<Field contentDocumentId={d} collab />")).toBe(true);
    expect(mentionsCollabOptIn("React.createElement(Field, { collab: true })")).toBe(true);
    expect(mentionsCollabOptIn("const p = { ...props }; // collab is opt-in here")).toBe(false);
    expect(mentionsCollabOptIn("/* collab must stay off in admin */")).toBe(false);
  });

  it("lets no surface outside the allowlist mention the opt-in", () => {
    const offenders = SURFACES.filter(
      (file) => file !== MAY_OPT_IN && !MAY_MENTION.has(file) && mentionsCollabOptIn(read(file)),
    );

    // This is the regression that mattered: admin forms naming `collab` at all is how the socket came back.
    expect(offenders).toEqual([]);
  });

  it("keeps the allowed surface actually opting in, so the rule is not inert", () => {
    expect(mentionsCollabOptIn(read(MAY_OPT_IN))).toBe(true);
  });
});

function read(relativePath: string): string {
  return readFileSync(resolve(ROOT, relativePath), "utf8");
}
