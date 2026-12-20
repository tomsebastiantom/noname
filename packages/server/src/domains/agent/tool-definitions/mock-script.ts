/**
 * Deterministic per-catalogue-type agent scripts (moved out of the removed framework mock executor).
 *
 * They are draft-only scripts over the real tool definitions: a script that reimplemented the
 * tools would prove the mock, not the tool. The agent-eval fixture driver replays these steps as
 * model tool calls through the native loop, and the native mock runner executes them directly for
 * the deterministic tests/walks.
 */

export function slugFromPrompt(prompt: string, fallback: string): string {
  const named = prompt.match(/\b(?:named|called)\s+([a-z0-9-]+)/i);
  if (named?.[1]) return named[1].toLowerCase();
  const words = prompt
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 3);
  if (words.length > 0) return words.join("-").slice(0, 48);
  return fallback;
}

/**
 * One step of a deterministic per-type script.
 *
 * `args` is a function of the run, not a constant: a localization step needs the content entry the
 * operator opened, and a fixed document id would make the mock pass by reading a document that
 * does not exist.
 */
export interface MockScriptStep {
  tool: string;
  args: (input: Record<string, unknown>, prompt: string, slug: string) => Record<string, unknown>;
  report: string;
}

/**
 * The deterministic script for one catalogue type (F4 gap G8, §5.7).
 *
 * It is **draft-only** and it calls the **real tools**, through the same seam a model-backed run
 * uses. Reads come first, then exactly one propose per draft kind the entry names, then a summary.
 * An untyped (editor) run returns no script: that path has its own script in the native mock
 * runner, because it exercises the editor prompt and the live-patch tools rather than a catalogue
 * entry.
 */
export function scriptForCatalogueType(agentType: string | null): MockScriptStep[] {
  switch (agentType) {
    case "analyst":
      return [
        { tool: "readAnalytics", args: () => ({ limit: 25 }), report: "Read analytics" },
        {
          tool: "readReportDataset",
          args: () => ({ dataset: "commerce.orders", limit: 10 }),
          report: "Read the orders dataset",
        },
        { tool: "readOrders", args: () => ({ limit: 10 }), report: "Read orders" },
        { tool: "readReplaySessions", args: () => ({ limit: 5 }), report: "Read replay sessions" },
        { tool: "readFeatureFlags", args: () => ({ limit: 10 }), report: "Read feature flags" },
      ];
    case "audience":
      return [
        { tool: "readActivityTypes", args: () => ({}), report: "Read activity types" },
        {
          tool: "readReportDataset",
          args: () => ({ dataset: "audiences.members", limit: 10 }),
          report: "Read audience members",
        },
        {
          tool: "generateAudienceDraft",
          args: (_input, prompt, slug) => ({
            audienceKey: slug,
            description: prompt.slice(0, 500),
          }),
          report: "Proposed an audience draft",
        },
      ];
    case "site_builder":
      return [
        {
          tool: "readContentInventory",
          args: () => ({ type: "page", limit: 10 }),
          report: "Read the content inventory",
        },
        {
          tool: "generateLayoutDraft",
          args: (_input, prompt, slug) => ({ prompt, templateName: slug }),
          report: "Proposed a layout draft",
        },
        {
          tool: "generateContentDraft",
          args: (_input, prompt) => ({ prompt, contentType: "page" }),
          report: "Proposed a content draft",
        },
      ];
    case "localization": {
      // The content type a translation is validated against is the run's target, never a constant (DEF-WF-4).
      const contentType = (input: Record<string, unknown>): string => {
        const value = input.targetContentType;
        return typeof value === "string" && value.trim().length > 0 ? value.trim() : "page";
      };
      return [
        {
          tool: "readContentInventory",
          args: (input) => ({ type: contentType(input), limit: 10 }),
          report: "Read the content inventory",
        },
        {
          tool: "generateTranslatedContentDraft",
          args: (input, prompt) => ({
            documentId:
              typeof input.targetContentDocumentId === "string"
                ? input.targetContentDocumentId
                : "",
            contentType: contentType(input),
            targetLocale: typeof input.targetLocale === "string" ? input.targetLocale : "fr-CA",
            instructions: prompt.slice(0, 500),
          }),
          report: "Proposed a translated content draft",
        },
      ];
    }
    case "migration":
      return [
        {
          // The migration agent's first act is reading the source it was pointed at; with no source the tool refuses
          // as data (`missing_source`) and the script continues.
          tool: "readExternalSite",
          args: (input) => ({
            sourceRef: typeof input.sourceRef === "string" ? input.sourceRef : "",
            path: "/",
          }),
          report: "Read the external site's outline",
        },
        {
          tool: "readContentInventory",
          args: () => ({ type: "page", limit: 10 }),
          report: "Read the content inventory",
        },
        {
          tool: "generateLayoutDraft",
          args: (_input, prompt, slug) => ({ prompt, templateName: slug }),
          report: "Proposed a layout draft",
        },
        {
          tool: "generateContentDraft",
          args: (_input, prompt) => ({ prompt, contentType: "page" }),
          report: "Proposed a content draft",
        },
        {
          tool: "generateRedirectMapDraft",
          args: (_input, prompt) => ({ prompt }),
          report: "Proposed a redirect map draft",
        },
      ];
    case "ops":
      return [
        {
          tool: "readReportDataset",
          args: () => ({ dataset: "comms.deliveries", limit: 10 }),
          report: "Read the deliveries dataset",
        },
        { tool: "readDeliveries", args: () => ({ limit: 10 }), report: "Read deliveries" },
        {
          tool: "generateTemplateDraft",
          args: (_input, prompt) => ({ prompt }),
          report: "Proposed a template draft",
        },
        {
          tool: "generateStateMachineDraft",
          args: (_input, prompt, slug) => ({
            stateMachineType: slug.replace(/[^a-z0-9_-]/g, "-"),
            description: prompt.slice(0, 500),
          }),
          report: "Proposed a state machine draft",
        },
        {
          tool: "generateAudienceDraft",
          args: (_input, prompt, slug) => ({
            audienceKey: slug,
            description: prompt.slice(0, 500),
          }),
          report: "Proposed an audience draft",
        },
      ];
    case "automation":
      return [
        {
          tool: "generateStateMachineDraft",
          args: (_input, prompt, slug) => ({
            stateMachineType: slug.replace(/[^a-z0-9_-]/g, "-"),
            description: prompt.slice(0, 500),
          }),
          report: "Proposed a state machine draft",
        },
        {
          tool: "generateTemplateDraft",
          args: (_input, prompt) => ({ prompt }),
          report: "Proposed a template draft",
        },
        {
          tool: "generateAudienceDraft",
          args: (_input, prompt, slug) => ({
            audienceKey: slug,
            description: prompt.slice(0, 500),
          }),
          report: "Proposed an audience draft",
        },
      ];
    default:
      return [];
  }
}
