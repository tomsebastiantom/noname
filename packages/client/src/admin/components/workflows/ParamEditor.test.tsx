import type { WorkflowValidationIssueDto } from "@noname/contracts/workflows";
import { layoutEntry } from "@noname/layout-defaults";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ParamEditor } from "./ParamEditor";
import type { ParamEditorLabels } from "./workflows-admin-labels";

/**
 * A rendered-control test for the one place the "Add default case" guard is visible.
 *
 * The model already refuses a second default (`addSwitchCase`), but the button must also be disabled: a click that
 * silently does nothing is worse than a control that says it cannot be done. `renderToStaticMarkup` runs the component
 * in the node test environment (no DOM needed), so the assertion is on the shipped markup rather than on the source.
 */

const SWITCH_SCHEMA = {
  type: "array",
  minItems: 1,
  maxItems: 20,
  items: {
    type: "object",
    properties: {
      when: {
        type: "object",
        additionalProperties: {
          anyOf: [{ type: "string" }, { type: "boolean" }],
        },
      },
      goto: { type: "string" },
    },
    required: ["goto"],
    additionalProperties: false,
  },
};

const CONTEXT = { stepIds: [], audiences: [], audienceFacts: [] };
const ISSUES: WorkflowValidationIssueDto[] = [];
const LABELS = (() => {
  const spec = layoutEntry("admin_workflows")?.spec as
    | { elements?: Record<string, { type?: unknown; props?: Record<string, unknown> }> }
    | undefined;
  const panel = Object.values(spec?.elements ?? {}).find(
    (element) => element.type === "WorkflowsAdmin",
  );
  return (panel?.props ?? {}) as unknown as ParamEditorLabels;
})();

function render(cases: Array<{ when: Record<string, unknown> | null; goto: string }>): string {
  return renderToStaticMarkup(
    <ParamEditor
      schema={SWITCH_SCHEMA}
      value={cases}
      onChange={() => undefined}
      context={CONTEXT}
      labels={LABELS}
      issuePath="steps[0].params"
      issues={ISSUES}
    />,
  );
}

/** The markup of the button whose label is "Add default case". */
function addDefaultButton(html: string): string {
  const label = "Add default case";
  const end = html.indexOf(label) + label.length;
  const start = html.lastIndexOf("<button", end);
  return start < 0 ? "" : html.slice(start, end + 16);
}

describe("the switch editor's default-case control", () => {
  it("disables 'Add default case' when the switch already has a default", () => {
    const html = render([
      { when: { "repeatBuyer.member": true }, goto: "end" },
      { when: null, goto: "end" },
    ]);
    expect(addDefaultButton(html)).toMatch(/\sdisabled(?:="")?[\s>]/);
  });

  it("offers 'Add default case' when there is none", () => {
    const html = render([{ when: { "repeatBuyer.member": true }, goto: "end" }]);
    expect(addDefaultButton(html)).not.toMatch(/\sdisabled(?:="")?[\s>]/);
  });
});
