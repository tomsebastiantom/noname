# B4 — `generateForm`: the fourth AI target, and why it returns a patch

**Status:** implemented on `lane/L14` (commit `9036a1a9`), awaiting integration.
**Date:** 2026-12-05
**Workstream:** [RFC-BACKLOG-VERIFIED](../2026-12-04/RFC-BACKLOG-VERIFIED.md) B4 · [RFC-FORM-004](../2026-11-23/RFC-FORM-004-AI-AUTHORING.md) A1/A2
**Owner path:** `packages/server/src/domains/ai-generation/**`, `packages/contracts/src/ai.ts`

This is the decision record for the server half of B4. The admin surface (A3, template seeds A4)
is a different lane; this note covers the generation target, its validation/retry, the proposal
shape, and the boundary choices an integrator has to know before merging.

---

## 1. What the problem actually was

`AIPipeline` had three targets and no seam for a fourth: the target name was a literal union in
`ports.ts`, re-typed in `service.ts`, and switched on in **two** places in `providers.ts` (the system
prompt and the no-credential mock). Nothing in the pipeline could reach the form validators that the
publish path already ran, and nothing in it could express a partial change — a target either returned
an opaque spec or nothing.

A generated form is the first AI output in this repository that a human depends on as a
**data-collection contract**. That difference, not model quality, is what the decisions below follow
from.

## 2. Decisions

| # | Decision | Options (with OSS precedent) | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| D1 | The generator validates with **`validateFormDefinition` + `validatePublishableForm`**, the exact pair the publish path runs | (a) a generator-specific schema; (b) reuse the publish pair; (c) validate in the client | **(b)** | One grammar. The form service already runs this pair on create/update/publish, so "generation accepted it" and "publish will accept it" cannot drift. Precedent: Terraform's `validate` and `plan` share the provider schema; Pydantic models reused by FastAPI's request and response paths. | delete the gate; the route still parses its response |
| D2 | The server **returns a proposal** and writes nothing | (a) create the draft row here; (b) return the definition/patch to the caller; (c) return the raw model response | **(b)** | A second write path is a second gate. The operator applies the result through the existing `POST /api/forms` / `PUT /api/forms/:id`, which run the ordinary gate. Precedent: WordPress/Sanity/Storyblok AI drafts are drafts; `terraform plan` is not `terraform apply`. | add a forms write port (a new boundary, deliberately not taken) |
| D3 | Regeneration is a **field-level patch** against the current draft | (a) replace the draft; (b) field-level patch; (c) a chat that edits in place | **(b)** | RFC-FORM-004 §3: applying must be explicit so an operator's earlier edits survive. (c) duplicates the editor's state model (RFC §6 option C). | make the patch an empty list and return a replacement definition — worse, but the contract stays valid |
| D4 | Patch operations are **semantic, not JSON Patch** (`add/remove/rename/retype/options/update/reorder/meta/logic`) | (a) RFC 6902 JSON Patch; (b) RFC 7386 merge patch; (c) semantic field operations | **(c)** | RFC 6902 addresses JSON pointers, so a "rename" is a delete plus an add at a pointer, and the client cannot show "retyped" or "options changed" without re-deriving it from the pointers. The RFC's diff is expressed in fields. Precedent: Kubernetes strategic merge patch (semantic per-kind) vs plain merge patch. | emit an RFC 6902 document instead; the applier is the only thing to rewrite |
| D5 | **One** retry, fed the validator's own `field: message (code)` list | (a) unbounded retry; (b) one retry with errors; (c) no retry | **(b)** | RFC §2 rule 2 and §4 rule 4. One retry is the difference between a fixable malformed answer and a loop that spends the tenant's tokens. Precedent: Instructor / Pydantic-AI `retry_on_validation_error` (bounded), Outlines' constrained decoding. | make it zero; the failure message already names the errors |
| D6 | An instruction-override description is refused **before** the call, and the description is fenced as data | (a) rely on output validation alone; (b) refuse obvious overrides + fence + validate output | **(b)** | Output validation already neutralises a hidden field (it would still be a field), but paying for a generation to reject it is worse than not making it, and the operator gets a specific message. Precedent: OWASP LLM01's input-validation + least-privilege guidance; the fence is the standard "data, not instructions" delimiter. The detector is deliberately narrow (it requires an *instructions* noun), so "ask whether they ignore our previous emails" still generates. | drop the detector; the output gate remains |
| D7 | One **target registry** (`ai-generation/targets.ts`); `providers.ts` does a table lookup | (a) a fourth arm in each of the three switches; (b) one registry | **(b)** | The task's "no second dispatch path" and the root cause above. A missing arm is now a type error rather than a silent `default:` response. Precedent: the repo's own executor registries (`handles(type)` / composite executors) and Spring's `Map<String, Handler>` dispatch. | restore the switches; the registry stays as data |
| D8 | The wire contract is a **`@noname/contracts/ai` subpath**, not a barrel export | (a) edit `contracts/src/index.ts` (hot file, forbidden to a lane); (b) subpath export; (c) duplicate the schemas in the server | **(b)** | The barrel is the integrator's. Precedent in this repository: `@noname/contracts/edge` (L6), `@noname/contracts/workflows` (L7), `@noname/contracts/mcp` (L12). | add `export * from "./ai"` to the barrel and delete the subpath |
| D9 | The **contract schema is a validator inside the gate**, not only the route's response parse | (a) let `parseWire` be the shape authority; (b) parse it in the gate and treat a violation as a retry | **(b)** | (a) makes a model response that the contract refuses (an out-of-range `maxRating` passes `validateFormDefinition`) a `ContractError` 500 in the route — a 500 for model output, which is the one thing the guardrail forbids. | remove the parse; add a Known-issue entry |
| D10 | **`settings` is not patchable** | (a) patch settings like any other section; (b) leave them to the operator | **(b)** | A regeneration must not silently flip `marketing`, `captcha`, `partialCapture` or `closeAfter` — those are distribution decisions with legal consequences. The candidate keeps the draft's settings, and a test asserts no operation can carry them. | add a `settings` operation (needs a review of the legal consequence) |
| D11 | The route requires **`CONTENT_DRAFT_WRITE`** | (a) a new `ai:generate` key; (b) `CONTENT_DRAFT_WRITE`; (c) `AGENT_MANAGE` | **(b)** | A generated form is a draft edit: the people who may author a form by hand are the people who may author one from a sentence. A new key needs a ZITADEL role sync (STABLE vocabulary, see `permissions.ts`), and `AGENT_MANAGE` is about the agent runtime, not authoring. | add a key and a role mapping |
| D12 | The checkout allowlist comes from the **request context**, and `payment` fails closed | (a) inject the forms checkout port into the pipeline (new composition wiring); (b) accept `checkoutAvailable` in the closed context | **(b)** | The RFC's §4 context table already carries "whether a checkout provider is configured"; the admin already knows it from capabilities. Absent means not payable, which matches the forms publish gate (`domains/forms/service.ts` refuses a paid form without a provider). | pass a `() => boolean` into `createAIPipelineDomain` and ignore the request field |

### The one non-obvious type decision

The port types for a proposal are the **wire** types (`FormDefinitionDto`, `FormPatchDto`), not the
`@noname/documents` interfaces. The two are structurally close but not assignable in the safe
direction: `form-logic.ts`'s condition group permits both `all` and `any` to be absent, while
`contracts/forms.ts` requires exactly one of them. Using the wire types means the accepted artifact is
literally what the client will parse — no cast, no translation layer that could translate differently
— and the publish validators accept it structurally (the strict type is assignable to the loose one).

## 3. What the guardrails are, mechanically

| Guardrail | Where it is enforced | Test |
|---|---|---|
| Nothing unvalidated is returned | `gateGeneratedForm` (grammar → allowlist → publish gate → evaluator probe) | `refuses output that is unpublishable…`, `fails as a named 422…` |
| One bounded retry | `generateForm`'s `FORM_GENERATION_ATTEMPTS = 2` loop; second prompt appends `formGenerationRepairPrompt` | `retries once with the validator's own errors and then accepts` |
| Named failure, never a 500 | `FormGenerationError` 422, `FormPromptRejectedError` 422, `AIProviderUnavailableError` 503 — all `DomainError`, mapped by `handleDomainError` | `maps an instruction-override description to a named 422`, `maps unvalidatable output to a named 422…` |
| No model output becomes live state | there is no forms writer in this domain at all; the result's `status` is the literal `"draft"` and carries no id/slug | `returns a proposal with no identity, slug or live status…` |
| A regeneration cannot silently drop edits | the patch is derived from the current draft and the *applied* candidate is validated | `validates what applying the patch produces, not the raw response` |
| A model response cannot break the wire | the contract schema is parsed inside `shapeGeneratedForm` | `treats a response the wire schema refuses as invalid output, not a server error` |
| The prompt carries no tenant data | `prompts/form-system.ts` enumerates the context (allowlist, locales, vertical, checkout); tests assert the prompt is fenced | `carries the closed tenant context into the system prompt and the allowlist` |

## 4. What changes on the wire / what an integrator must do

- New route descriptor: `POST /api/ai/generate-form` in `aiGenerationRouteTable`
  (`packages/contracts/src/ai.ts`), response `generatedFormSchema`.
- **Mount (hot file, not touched here):** `packages/server/src/bootstrap.ts` line 510-513 builds
  `aiPipeline`; add `app.route("/api/ai", createAIGenerationRoutes(aiPipeline.service));` plus the
  import from `./domains/ai-generation`. That is +2 lines and +1 mount, so
  `packages/server/src/bootstrap-size.test.ts` needs `MAX_LINES 950 → 951` and
  `MAX_ROUTE_MOUNTS 15 → 16` — or the mount waits for the `composition/*` extraction (D-012/009).
- **Barrel (hot file, not touched):** if a consumer wants the AI schemas from `@noname/contracts`
  directly, add `export * from "./ai";` and delete the `./ai` subpath. Both exist today without it.
- No migration, no schema change: the audit rows reuse `ai_generations` with
  `target_type = 'form'` (already `text`, already indexed by org + time).
- No client work in this lane: the prompt box, the draft banner and the apply button are A3.

## 5. Known limits (what this does not prove)

1. **No live model was called.** Every test uses the provider port as a scripted double; the
   no-credential provider answers with the registry's deterministic form so local dev works, but the
   prompt/schema pair has not been evaluated against a real model. RFC-FORM-004 §6 falsifier 2
   (retries > ~20 % on an eval set) is therefore **unmeasured**, and named as such in the lane ledger.
2. **A patch is only as good as the rename heuristic.** A renamed field that also changed its type is
   expressed as remove + add (deliberate); the operator sees two operations instead of one.
3. **`settings` are not regenerable** (D10) — by design, but it means "make this a marketing form with
   a consent block" is an editor action, not a regeneration.
4. **The injection detector is pattern-based** — a novel phrasing passes to the model; the output gate
   is the real defence (D6), so the exposure is cost, not safety.
