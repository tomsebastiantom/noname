import { workflowCapabilities } from "./capabilities";
import {
  DOCUMENT_NAME_PATTERN,
  EVENT_NAME_PATTERN,
  STEP_ID_PATTERN,
  validateWorkflowDocument,
} from "./document";

/**
 * The workflow domain's half of the AI proposal seam (DECISION-WORKFLOW-AUTHORING-UX D7).
 *
 * The AI pipeline owns the provider call and the bounded retry; the workflow domain owns the grammar. So the
 * validator handed to the pipeline is `validateWorkflowDocument` — the same function `createDraft`, `publish` and
 * `POST /validate` call — and the system prompt is built from the capability manifest, which is itself derived from
 * the document grammar. A model cannot be offered a step the validator rejects, because there is one source.
 */
export function workflowGenerationContext() {
  const manifest = workflowCapabilities();
  const kinds = manifest.steps
    .map(
      (step) =>
        `${step.type} (${step.blocking ? "parks" : "does not park"}; ${step.allowsNext ? "accepts next" : "routes itself or ends"}): ${step.summary}`,
    )
    .join("\n");
  const systemPrompt = [
    "You are a JSON generator for a platform called noname. Generate one workflow document as JSON and respond with the JSON object only — no commentary, no markdown fence.",
    `Shape: { name (string matching ${DOCUMENT_NAME_PATTERN.source}), description? (string), trigger: { event (string matching ${EVENT_NAME_PATTERN.source}) }, steps: non-empty array }.`,
    `Each step: { id (${STEP_ID_PATTERN.source}, unique), kind, params, optional next (another step id or "end"), optional catch (step id), optional retry ({ attempts: 1..5 }) }.`,
    `Limits: ${JSON.stringify(manifest.limits)}.`,
    "Supported step kinds and their contracts:",
    kinds,
    "Parameter schemas (JSON Schema, strict — unknown keys are rejected):",
    JSON.stringify(
      manifest.steps.map((step) => ({ type: step.type, parameters: step.parameters })),
    ),
    "Use only the kinds and parameters above. A switch needs a default case (a case with no `when`) as its last entry. Do not invent steps or fields.",
  ].join("\n");
  return {
    systemPrompt,
    validate(document: unknown) {
      const result = validateWorkflowDocument(document, { driver: "durable" });
      return result.valid
        ? { valid: true as const, document: result.document as unknown as Record<string, unknown> }
        : {
            valid: false as const,
            problems: result.issues.map((issue) =>
              issue.path ? `${issue.path}: ${issue.message}` : issue.message,
            ),
          };
    },
  };
}
