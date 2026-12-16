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
export const AI_GENERATION_TARGETS = [
  "layout",
  "content",
  "aggregate_type",
  "form",
  "workflow",
  // F4: the four shapes the six agents propose. Each is a target, not a special case, so its instructions and its
  // deterministic double live in this one registry — the failure this file exists to prevent (§4 D4).
  "audience",
  "template",
  "translation",
  "redirect_map",
] as const;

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
    /**
     * A content entry is proposed as the values the **write path** takes (flat per-field values plus the locale the
     * caller asked for), not as the stored representation: localizable fields are stored as locale maps, but a draft
     * is written through `prepareContentWrite`, which builds that map from the flat value and refuses a bare map
     * ("write with ?locale="). The double used to add a `slug` the seeded `page` type does not declare — review would
     * show a field the write then drops — so it answers exactly the fields of that type (OBS-WE-1).
     */
    devResponse: (prompt) => ({
      title: "Generated content",
      body: prompt.slice(0, 200),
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
  workflow: {
    // The grammar instructions are owned by the workflow domain (`workflowGenerationContext()` builds them from
    // the capability manifest) and are always passed on the call, exactly like `form`. This entry is only the
    // provider's fallback for a caller that supplies none — it deliberately states no grammar of its own.
    systemPrompt: `${BASE}Generate a workflow document for the operator's description as a JSON object.`,
    devResponse: () => ({
      name: "generated-flow",
      trigger: { event: "workflow.generated" },
      steps: [
        { id: "wait", kind: "wait", params: { days: 1 } },
        { id: "done", kind: "end", params: { reason: "generated sample" } },
      ],
    }),
  },
  audience: {
    systemPrompt: `${BASE}Generate an audience rule as JSON. Required: activityType (string), activityVersion (integer), condition (object), action ("assign" or "remove"), and for "assign" an expiry ({"afterMs": integer} or {"untilRevoked": true, "revokedBy": {"activityType", "activityVersion", "condition"}}). A condition is either {"all": [...]} or {"any": [...]} of clauses {field, operator, value}; operator is one of equals, notEquals, in, gt, gte, lt, lte, exists. Use only fields the activity type registers. Respond with the JSON object only.`,
    devResponse: () => ({
      activityType: "forms.submitted",
      activityVersion: 1,
      // The one activity type every deployment registers (forms/activity.ts): a double that names an unregistered type
      // would make every mock audience run refuse as invalid_output, which would hide the tool it is supposed to prove.
      condition: {
        all: [
          { field: "form_version", operator: "gte", value: 1 },
          { field: "consent_granted", operator: "equals", value: true },
        ],
      },
      action: "assign",
      expiry: { afterMs: 30 * 24 * 60 * 60 * 1000 },
    }),
  },
  template: {
    systemPrompt: `${BASE}Generate a notification email template as JSON. Required: template_key (lowercase kebab-case), subject (string, may contain {{variables}}), and spec (a json-render email tree with a root and elements). Optional: category ("transactional", "operational" or "marketing") and channels ({sms:{body}, in_app:{title,body,deepLink}, push:{title,body,deepLink}}) where a deepLink is an app path starting with "/". Respond with the JSON object only.`,
    devResponse: () => ({
      template_key: "generated-notification",
      subject: "Your receipt",
      category: "transactional",
      spec: {
        root: "root",
        elements: {
          root: { type: "Container", props: {}, children: [] },
        },
      },
    }),
  },
  translation: {
    systemPrompt: `${BASE}Translate the content entry you are given into the target locale. Return JSON containing only the translatable fields, keeping every key, structure and rich-text shape identical to the source. Never translate identifiers, slugs, URLs or numbers. Respond with the JSON object only.`,
    devResponse: (prompt) => ({
      title: `[translated] ${prompt.slice(0, 60)}`,
      body: prompt.slice(0, 200),
    }),
  },
  redirect_map: {
    systemPrompt: `${BASE}Generate a redirect map as JSON: {"rules": [{"from": "/old-path", "to": "/new-path", "status": 301 or 308, "enabled": true}]}. Every from/to is a same-origin path beginning with "/" and never "//". One rule per old URL; no chains, no query strings, no external hosts. Respond with the JSON object only.`,
    devResponse: () => ({
      rules: [
        { from: "/old-home", to: "/", status: 301, enabled: true },
        { from: "/old-about", to: "/about", status: 301, enabled: true },
      ],
    }),
  },
};
