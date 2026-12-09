/**
 * The AI generation target registry — one declaration per target.
 *
 * Before this file, "a target" was declared in four places that had to agree: the `targetType` union
 * in `ports.ts`, the dispatch literal in `service.ts`, the `buildSystemPrompt` switch in `providers.ts`
 * and its twin `mockResponse` switch. That is why a fourth target looked like "add another switch" —
 * and why a target could exist in one place and be missing from another (a `form` target would have
 * been a silent `default:` fallback rather than a compile error).
 *
 * A target is now one entry: its name, the instructions a provider sends when the call does not carry
 * its own, and the deterministic development double the no-credential provider answers with. The
 * registry is the single dispatch table the pipeline iterates; `AIGenerationTarget` is derived from it,
 * so adding a target without providing its behaviour is a type error, not a fallback.
 *
 * The `form` entry's instructions are deliberately thin: a generated form gets RFC-FORM-004 §4's
 * context-dependent system prompt from `prompts/form-system.ts`, passed on the request. This entry is
 * the fallback for a caller that supplies none (and the mock provider's answer).
 */
export const AI_GENERATION_TARGETS = ["layout", "content", "aggregate_type", "form"] as const;

export type AIGenerationTarget = (typeof AI_GENERATION_TARGETS)[number];

export interface AIGenerationTargetDefinition {
  /** Instructions sent as the system prompt when a request does not carry one. */
  systemPrompt: string;
  /** The no-credentials double. It is still validated and retried like a real response. */
  devResponse(prompt: string): unknown;
}

const BASE = "You are a JSON generator for a platform called noname. ";

export const AI_GENERATION_TARGET_REGISTRY: Record<
  AIGenerationTarget,
  AIGenerationTargetDefinition
> = {
  layout: {
    systemPrompt: `${BASE}Generate json-render layout specs. The response must be valid JSON with a root element and children. Use these component types: container, heading, text, image, button, grid, card. Each element has: type (string), props (object), children (array, optional).`,
    devResponse: (prompt) => ({
      type: "container",
      props: { style: "flex flex-col gap-4 p-4" },
      children: [
        { type: "heading", props: { text: "Generated Layout", level: 1 } },
        { type: "text", props: { content: prompt.slice(0, 100) } },
      ],
    }),
  },
  content: {
    systemPrompt: `${BASE}Generate content entries as JSON objects. Fields depend on content type. Common fields: title (string), body (string), slug (string), image (string), tags (string array).`,
    devResponse: (prompt) => ({
      title: "Generated Content",
      body: prompt.slice(0, 200),
      slug: prompt.toLowerCase().replace(/\s+/g, "-").slice(0, 50),
    }),
  },
  aggregate_type: {
    systemPrompt: `${BASE}Generate aggregate definitions as JSON (they are translated to workflow documents; the platform no longer executes them with XState). Required fields: id (string), initial (string), states (object). Each state has: on (object mapping event names to { target: stateName }). Use states like: idle, active, pending, completed, failed, cancelled.`,
    devResponse: (prompt) => ({
      id: crypto.randomUUID(),
      name: prompt.split(" ").slice(0, 3).join("_"),
      initial: "idle",
      states: {
        idle: { on: { start: { target: "active" } } },
        active: { on: { complete: { target: "done" } } },
        done: { type: "final" },
      },
    }),
  },
  form: {
    systemPrompt: `${BASE}Generate a form definition (RFC-FORM-004) as JSON. Required: title (string) and fields (array). Each field: key (snake_case, unique), type (one of the catalogue's field types), label (string or locale map), and optional required/options/constraints/consent. Include an email or phone field, and a consent field whenever the description implies marketing. Respond with the JSON object only.`,
    devResponse: () => ({
      title: "Generated form",
      fields: [
        { key: "full_name", type: "text", label: "Full name", required: true },
        { key: "email", type: "email", label: "Email", required: true },
        {
          key: "consent",
          type: "consent",
          label: "Email me about future classes",
          consent: { purpose: "marketing", version: "2026-12-05" },
        },
      ],
    }),
  },
};
