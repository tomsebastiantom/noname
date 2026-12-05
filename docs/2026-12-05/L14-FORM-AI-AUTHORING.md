# B4 — `generateForm`: the fourth AI target, and why it returns a patch

**Status:** implemented on `lane/L14` (`7450869d`, review fixes `b81acca5`), awaiting integration.
**Date:** 2026-12-05
**Workstream:** [RFC-BACKLOG-VERIFIED](../2026-12-04/RFC-BACKLOG-VERIFIED.md) B4 · [RFC-FORM-004](../2026-11-23/RFC-FORM-004-AI-AUTHORING.md) A1/A2
**Owner path:** `packages/server/src/domains/ai-generation/**`, `packages/contracts/src/ai.ts`

This is the decision record for the server half of B4. The admin surface (A3) and the template
seeds (A4) are a different lane; **B4 will be recorded PARTIAL at merge** (A1/A2 built, A3/A4 open) and
the backlog row is the integrator's. This note covers the generation target, its validation/retry, the
proposal shape, and the boundary choices an integrator has to know before merging.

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
| D1 | The generator validates with **`validateFormDefinition` + `validatePublishableForm`**, the exact pair the publish path runs | (a) a generator-specific schema; (b) reuse the publish pair; (c) validate in the client | **(b)** | One grammar: "generation accepted it" and "publish will accept it" cannot drift. Precedent: Terraform's `validate` and `plan` share the provider schema; Pydantic models reused by FastAPI's request and response paths. | delete the gate; the route still parses its response |
| D2 | The server **returns a proposal** and writes nothing | (a) create the draft row here; (b) return the definition/patch to the caller; (c) return the raw model response | **(b)** | A second write path is a second gate. The operator applies the result through the existing forms routes, which run the ordinary gate. Precedent: WordPress/Sanity/Storyblok AI drafts; `terraform plan` is not `apply`. | add a forms write port (a new boundary, deliberately not taken) |
| D3 | Regeneration is a **field-level patch** against the current draft | (a) replace the draft; (b) field-level patch; (c) a chat that edits in place | **(b)** | RFC-FORM-004 §3: applying must be explicit so earlier edits survive. (c) duplicates the editor's state model (RFC §6 option C). | make the patch an empty list and return a replacement definition |
| D4 | Patch operations are **semantic, not JSON Patch** (`add/remove/rename/retype/options/update/reorder/meta/logic`) | (a) RFC 6902 JSON Patch; (b) RFC 7386 merge patch; (c) semantic field operations | **(c)** | Pointers cannot say "retyped" or "options changed", and the RFC's diff is expressed in fields. Precedent: Kubernetes strategic merge patch (semantic per-kind) vs plain merge patch. | emit an RFC 6902 document instead; the applier is the only thing to rewrite |
| D5 | **One** retry, fed the validator's own `field: message (code)` list | (a) unbounded retry; (b) one retry with errors; (c) no retry | **(b)** | RFC §2 rule 2 and §4 rule 4; one retry distinguishes a fixable malformed answer from a loop that spends tokens. Precedent: Instructor/Pydantic-AI `retry_on_validation_error`, Outlines' constrained decoding. | make it zero; the failure already names the errors |
| D6 | An instruction-override description is refused **before** the call; the description is fenced as data | (a) rely on output validation alone; (b) refuse obvious overrides + fence + validate output | **(b)** | Output validation already neutralises a hidden field, but paying for a rejected generation is worse. Precedent: OWASP LLM01 input validation + least privilege. The detector requires the *instructions* as its object, so "ignore our previous emails" still generates (tested). | drop the detector; the output gate remains |
| D7 | One **target registry** (`ai-generation/targets.ts`); providers look the target up | (a) a fourth arm in each of three switches; (b) one registry | **(b)** | "No second dispatch path": a missing arm is a type error, not a silent `default:`. Precedent: the repo's own composite-executor `handles(type)` registries; Spring's `Map<String, Handler>` dispatch. | restore the switches; the registry stays as data |
| D8 | The wire contract is a **`@noname/contracts/ai` subpath**, not a barrel export | (a) edit `contracts/src/index.ts` (hot file); (b) subpath; (c) duplicate the schemas | **(b)** | The barrel is the integrator's. Precedent: `contracts/edge` (L6), `contracts/workflows` (L7), `contracts/mcp` (L12). | add `export * from "./ai"` to the barrel and delete the subpath |
| D9 | The **contract schema is a validator inside the gate**, not only the route's response parse | (a) let `parseWire` be the shape authority; (b) parse in the gate | **(b)** | (a) makes a response the contract refuses (an out-of-range `maxRating`) a `ContractError` 500 — a 500 for model output. | remove the parse; add a Known-issue entry |
| D10 | **`settings` are not generatable and not patchable** | (a) let the model set them; (b) strip on generation, leave them to the operator | **(b)** | A distribution decision (`marketing`, `captcha`, `partialCapture`, `closeAfter`, `notifyEmails`) has legal consequences and is the operator's. `generatedFormDefinitionSchema` omits `settings`/`presentation`/`logicTests`, and the shape pass strips them **before** the grammar runs. | add a `settings` operation (needs a legal review) |
| D11 | The route requires **`CONTENT_DRAFT_WRITE`** | (a) a new `ai:generate` key; (b) `CONTENT_DRAFT_WRITE`; (c) `AGENT_MANAGE` | **(b)** | A generated form is a draft edit; a new key means a ZITADEL role sync (STABLE vocabulary), and `AGENT_MANAGE` is about the agent runtime. | add a key and a role mapping |
| D12 | Checkout availability comes from the **composition**, with the request's claim as the fallback | (a) trust the request; (b) server-truth capability that overrides the claim; (c) refuse `payment` unconditionally | **(b)** | The admin's `checkoutAvailable: true` cannot conjure a provider. `createAIPipelineDomain({ capabilities: { checkoutAvailable } })` wins; absent, the claim is honoured and absent means not payable (fail closed). Wiring it is one line (bootstrap already holds the checkout port). | remove the capability; the claim is used |
| D13 | A response is reduced to its **authorable sections before the grammar**, not after | (a) validate the raw response then strip; (b) strip then validate | **(b)** | The grammar *executes* declared fixtures (`validateFormLogic` → `runFormLogicTests`), so a fixture echoed from the operator's draft used to refuse an otherwise valid proposal. Stripping first means the model cannot make its own fixture decisive. | validate raw (the 422 returns) |
| D14 | A regeneration **keeps the operator's fixtures** and clears them only when they break | (a) always clear; (b) always keep (a rename yields 422 `logic_test_failed`); (c) keep, clear on failure | **(c)** | Fixtures are the operator's, and a valid set should survive. When a rename/removal invalidates one, the clear is an explicit `logic { logicTests: [] }` operation — visible in the diff, never a silent drop. | always clear (the fixture problem disappears, the operator's work does not) |
| D15 | A patch carries **`baseHash`**; applying refuses on mismatch | (a) no binding; (b) the draft's sha256 over a canonical serialization | **(b)** | "Never overwrite edits silently" (RFC §3): a draft that changed after the generation started (another tab, a collaborator) must not receive the operations. Precedent: the repo's agent-draft and promote fingerprints; git's index/apply. | drop the hash; the patch applies to whatever draft is passed |
| D16 | Provider failures are **classified at the adapters**, before validation | (a) parse the body regardless of status; (b) check `response.ok` + wrap transport, typed 503; (c) retry and report 422 | **(b)** | With (a)/(c), a 401/429/5xx (no `choices` → `"{}"`) became `FORM_GENERATION_INVALID` after two paid calls — "your description was bad" for a rejected key. Only `JSON.parse` of the extracted content is model output (that `SyntaxError` is the retried one). Precedent: every provider SDK's typed HTTP error. | parse regardless; the 422 returns |
| D17 | A credential-less deployment says so: `mode: "live" \| "mock"` on the result | (a) fabricated draft, silently; (b) explicit mode field; (c) refuse and name the templates fallback (A4) | **(b)**, with (c) recorded as owed | RFC §6 falsifier 1 says degrade to templates *and say so*. Refusing outright would make local dev and the pre-A3 live walk impossible; the field makes the degraded mode impossible to present as a real generation. **A3 must render it.** | refuse instead; A4 becomes a prerequisite |
| D18 | The prompt's output vocabulary is **derived from the contract schemas** | (a) a hand-written shape sketch; (b) derive the key lists from `generatedFormDefinitionSchema`/`formFieldSchema` and pin it with a test; (c) `z.toJSONSchema` (≈6.9 KB per prompt) | **(b)** | A hand-written sketch is a fourth description that rots; the full JSON Schema is ~1.7k tokens per generation for rules the prompt already states. The key lists cannot drift, and a test asserts the prompt names every key. | restore a prose sketch |

### The one non-obvious type decision

The port types for a proposal are the **wire** types (`FormDefinitionDto`, `FormPatchDto`), not the
`@noname/documents` interfaces. The two are structurally close but not assignable in the safe
direction: `form-logic.ts`'s condition group permits both `all` and `any` to be absent, while
`contracts/forms.ts` requires exactly one of them. Using the wire types means the accepted artifact is
literally what the client will parse — no cast, no translation layer that could translate differently —
and the publish validators accept it structurally (the strict type is assignable to the loose one).

## 3. What the guardrails are, mechanically

| Guardrail | Where it is enforced | Test |
|---|---|---|
| Nothing unvalidated is returned | `gateGeneratedForm` (grammar → allowlist → publish gate → evaluator probe); the shape pass adds the contract and strips non-authorable sections | `refuses output that is unpublishable…`, `fails as a named 422…`, `treats a response the wire schema refuses…` |
| The model cannot choose a distribution decision | `generatedFormDefinitionSchema` (omit + strip before the grammar) | `strips settings, presentation and logic fixtures from an accepted definition`, `ignores a fixture the model declares…` |
| One bounded retry, validator's own errors | `generateForm`'s `FORM_GENERATION_ATTEMPTS = 2` | `retries once with the validator's own errors and then accepts` |
| A provider failure is 503 before validation, never a 422 | adapters (`response.ok`, transport wrapper) + `generateForm`'s typed catch | `providers.test.ts` (401/429/5xx/non-JSON/transport), `reports a typed provider failure as 503 with a single call` |
| A real defect is not masked | only `AIProviderUnavailableError` and content `SyntaxError` are classified; the evaluator probe is uncaught | `does not mask a storage or programmer failure as an unavailable provider` |
| Named failure, never a 500 | `FormGenerationError` 422, `FormPromptRejectedError` 422, `AIProviderUnavailableError` 503, `FormPatchError` 422/409 — all `DomainError` | route tests (422 bodies), `is a DomainError…`, `refuses a patch derived from a different draft` |
| No model output becomes live state | no forms writer in this domain; `status: "draft"`; no id/slug | `returns a proposal with no identity, slug or live status…` |
| A regeneration cannot overwrite edits | `baseHash` on the patch; `applyFormPatch` refuses a mismatch | `refuses to apply a patch to a draft that changed after the generation started` |
| A regeneration cannot silently drop fixtures | preserved by default; cleared only as an explicit operation | `keeps the operator's fixtures…`, `clears a fixture a field rename would break…` |
| A derive/applier disagreement is not a 500 | candidate + patch parsed against the wire schemas before returning | `http/routes.test.ts > answers 500 CONTRACT_VIOLATION…` proves the route still guards the contract |
| A model response cannot break the wire | shape pass parses the contract | `treats a response the wire schema refuses…` |
| The prompt carries no tenant data | `prompts/form-system.ts` enumerates the context; tested fencing | `carries the closed tenant context…`, `names every definition and field key…` |
| The degraded mode is visible | `mode` on the result; the mock provider is the only one that may claim it | `reports a fabricated draft as mock…`, `providers.test.ts > declares itself as the mock` |

## 4. What changes on the wire / what an integrator must do

- New route descriptor: `POST /api/ai/generate-form` in `aiGenerationRouteTable`
  (`packages/contracts/src/ai.ts`), response `generatedFormSchema`.
- **Mount (hot file, not touched here):** `packages/server/src/bootstrap.ts` lines 510-513 build
  `aiPipeline`; add `app.route("/api/ai", createAIGenerationRoutes(aiPipeline.service));` plus the
  import from `./domains/ai-generation`.
- **Bootstrap ratchet:** the mount is +2 lines and +1 mount. `bootstrap.ts` is 949 physical lines and
  `text.split("\n").length` reads **950** (trailing newline), so the raise is **950 → 952** and
  `MAX_ROUTE_MOUNTS 15 → 16`. The integrator verifies with
  `npx vitest run packages/server/src/bootstrap-size.test.ts` and `node -e` on the split count; folding
  the import into an existing line would make it 951, but no such line exists today.
- **Capability wiring (recommended, one line):** pass
  `capabilities: { checkoutAvailable: (orgId) => checkout.available(orgId) }` to
  `createAIPipelineDomain` (bootstrap already holds the checkout port). Without it the request's
  `checkoutAvailable` claim is used, which is the documented fallback.
- **Barrel (hot file, not touched):** if a consumer wants the AI schemas from `@noname/contracts`
  directly, add `export * from "./ai";` and delete the `./ai` subpath.
- No migration, no schema change: the audit rows reuse `ai_generations` with
  `target_type = 'form'` (already `text`, already indexed by org + time).
- `packages/server/tools/route-contracts.ts` lists `domains/ai-generation/http` in
  `CONTRACTED_DOMAINS`: it is a **newly added surface, mounted at integration**, and listing it now
  means a later route in that directory cannot regress unnoticed.
- No client work in this lane: the prompt box, the draft banner (which must render `mode: "mock"`) and
  the apply button are A3.

## 5. Known limits (what this does not prove)

1. **No live model was called.** Every test uses the provider port as a scripted double; the
   no-credential provider answers from the registry so local dev works, and the result says
   `mode: "mock"`. RFC-FORM-004 §6 falsifier 2 (retries > ~20 % on an eval set) is **unmeasured**.
2. **A3 must render `mode: "mock"`.** The field exists so the degraded mode cannot be silent; the
   surface that forgets it is the remaining risk (D17).
3. **The checkout fallback is a claim.** Until the capability is wired, a tenant that says
   `checkoutAvailable: true` without a provider can generate a payment field the publish gate will
   refuse. Fails closed when the claim is absent; the wiring removes the gap (D12).
4. **Fixtures are cleared on a rename, not retargeted.** The operation is explicit, but the operator
   retypes the expectation rather than the editor rewriting it (D14).
5. **A patch is only as good as the rename heuristic.** A renamed field that also changed its type is
   expressed as remove + add (deliberate); the operator sees two operations instead of one.
6. **The injection detector is pattern-based.** A novel phrasing passes to the model; the output gate
   is the real defence (D6), so the exposure is cost, not safety.
7. **`settings` are not regenerable** (D10): "make this a marketing form with a consent block" is an
   editor action, not a regeneration.
