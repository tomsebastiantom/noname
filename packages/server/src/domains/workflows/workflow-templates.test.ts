import { WORKFLOW_STARTER_TEMPLATES } from "@noname/contracts/workflow-templates";
import { describe, expect, it } from "vitest";
import { validateWorkflowDocument } from "./document";

/**
 * The C1 starter gallery ships documents that an operator's first Publish will pass. They are ordinary hand-written
 * documents, so they go through the same publish gate as any authored draft — a template that drifts from the grammar
 * would be a dead end offered by the UI.
 */
describe("the workflow starter templates (C1)", () => {
  it("has three distinct, hand-editable templates", () => {
    expect(WORKFLOW_STARTER_TEMPLATES).toHaveLength(3);
    expect(new Set(WORKFLOW_STARTER_TEMPLATES.map((template) => template.id)).size).toBe(3);
    expect(new Set(WORKFLOW_STARTER_TEMPLATES.map((template) => template.name)).size).toBe(3);
    for (const template of WORKFLOW_STARTER_TEMPLATES) {
      expect(template.document.name).toBe(template.name);
      expect(template.document.name).toBeTypeOf("string");
    }
  });

  it("passes the publish grammar for every template", () => {
    for (const template of WORKFLOW_STARTER_TEMPLATES) {
      const verdict = validateWorkflowDocument(template.document, { driver: "durable" });
      expect(verdict.issues, template.id).toEqual([]);
      expect(verdict.valid, template.id).toBe(true);
    }
  });
});
