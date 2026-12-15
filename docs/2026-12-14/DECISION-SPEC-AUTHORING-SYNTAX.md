# Spec authoring syntax: keep JSON, prefer JSX-like over OpenUI Lang — 2026-12-14

**Status:** direction decided; evaluation only, no implementation.
**Owner:** lead.
**Decision date:** 2026-12-14 (America/New_York).
**Recorded at:** `0cd2a42b` (`main`).

## Decision

Keep the json-render **`Spec` JSON as the canonical runtime, persistence, editor and
collaboration format**. Do not adopt OpenUI Lang or its positional syntax. If Noname adds a more
compact text authoring format, make it a **restricted JSX-like syntax with named props and
children that compiles to the existing `Spec`** — and prove it on real layouts before rolling it
out.

This is not a renderer migration. The existing `json-render` catalog, state/action system,
visual editor, Automerge collaboration and stored layout documents stay in place.

## Context

The UI pipeline is:

```
layout document (JSON in Postgres)
  -> edge schema
  -> json-render Spec { root, elements: { id: { type, props, children } } }
  -> Renderer
```

The platform seeds are already authored as TypeScript object literals through `specProps`, not
raw JSON ([specs.ts](../../packages/layout-defaults/src/specs.ts#L45-L71)). The stored form and
the admin layout entry edit surface are the JSON `Spec`. The visual editor owns structured
editing, and collaboration applies changes against the same tree.

The tools that make the current model work all rely on `Spec` structure:

- `packages/catalog/src/core.ts` defines wide, flat-props components through Zod — for example
  `LoginForm` has eight props including nested `views`, `messages` and `providers`
  ([core.ts](../../packages/catalog/src/core.ts#L220-L233)).
- The visual editor and Automerge bridge operate on element ids and children
  ([automerge-spec.ts](../../packages/collab/src/automerge-spec.ts)).
- `validateCatalogElement` validates a block against its catalog schema before it is rendered
  ([catalog index](../../packages/catalog/src/index.ts#L113-L143)).
- The AI editor receives the current full spec and returns a full updated spec through
  `patchLayoutDraft` ([patch-layout-draft.ts](../../packages/server/src/domains/agent/mastra/tools/patch-layout-draft.ts#L32-L41)).
  The system prompt currently truncates that injected spec at 14,000 characters
  ([orchestrate-system.ts](../../packages/server/src/domains/ai-generation/prompts/orchestrate-system.ts#L3-L38)).

## What OpenUI Lang is good at

OpenUI Lang is a compact, line-oriented, streaming-first language built for a model to generate
ephemeral UI from a component library. Its documented advantages are fewer tokens than JSON,
line-by-line rendering and tolerant recovery from invalid output
([introduction](https://www.openui.com/docs/openui-lang),
[specification](https://www.openui.com/docs/openui-lang/specification)).

Those are real benefits for an LLM-first, streamed, per-request UI. They are not the same
constraints as a persisted tenant layout edited by humans, an admin JSON editor, and a live
collaboration session.

OpenUI Lang 1.0 is also **a runtime, not just a wire syntax**: it has `$variables`, `Query`,
`Mutation`, `@Run`, `@Set`, custom functions and custom actions
([architecture](https://www.openui.com/docs/openui-lang/architecture)). Noname already has
json-render's `$state`, `$cond`, `$template`, `$bindState`, watches, catalog actions and
`MountAction`. Those are not 1:1 equivalents.

## Why not OpenUI Lang

1. **Positional props are unsafe for this catalog.** OpenUI maps positional arguments to props
   by Zod key order, with `null` used to skip optional arguments
   ([core rules](https://www.openui.com/docs/openui-lang/specification#core-rules)). Noname
   components have many named, optional and nested props. A schema reorder, a newly inserted
   optional prop, or one missing `null` silently changes the meaning of generated source. JSX-like
   named attributes are refactor-safe and readable.
2. **The semantic model overlaps rather than maps.** OpenUI's query/mutation/action runtime would
   duplicate or replace json-render's state, handlers, watchers and registry. A parser-only bridge
   would need a translation layer for every expression/action form, and would still have to
   preserve Noname ids for the editor, patches and collaboration.
3. **Invalid-part dropping is wrong for persisted layouts.** OpenUI's robustness model keeps what
   parses and drops the rest. For a stored tenant document, a save should fail loudly against the
   catalog rather than persist a partially missing page. Strict validation already exists here.
4. **The token win is not the whole payload.** A material share of the stored spec is tenant copy
   and nested label data; a positional syntax still has to carry all of it. The advertised "up to
   67% fewer tokens" is benchmarked against OpenUI's own JSON example, not against Noname's
   layouts.
5. **It is the wrong layer for the actual AI-editor bottleneck.** The editor currently sends the
   full spec into the prompt (truncated) and requires the model to return the full updated spec.
   Changing punctuation does not fix a full-document round-trip. Incremental patches addressed by
   element id, or a compact transport view with an id-preserving diff, would address the root
   cause more directly.

## Why JSX-like is the better text layer

Named props and natural children match the existing catalog and the flat-props rule. A layout
reads as structure rather than as repeated `type` / `props` / `children` keys:

```tsx
<AuthLayout layout="centered">
  <LoginForm redirectPath="/" views={loginViews} messages={loginMessages} />
</AuthLayout>
```

This also matches the repository's earlier design note: **JSX for humans, JSON for machines**
([FINDINGS.md](../2026-05-23/FINDINGS.md#L127-L147)).

The syntax must be a restricted data language, not React JSX:

- parse only JSON values and a closed set of declarative expression forms that compile to the
  existing json-render expressions (`$state`, `$cond`, `$template`, `$bindState`, actions);
- no imports, no arbitrary JavaScript execution, no component implementation lookup;
- keep element ids stable and explicit (or preserve them through the compiler), because the
  editor, collaborative sessions and patch tools address nodes by id;
- run every compiled result through the existing catalog validation before save or render;
- keep JSON canonical. A one-way JSX-like -> Spec compiler for seeds and developer previews is
  low-risk. A lossless, editable round-trip with editor-authored JSON is a separate problem and
  must not create a second source of truth.

## Options

| Option | What changes | Cost | Blast radius | Rollback | Verdict |
|---|---|---|---|---|---|
| A. Replace with OpenUI Lang runtime | Renderer, state/actions, queries, catalog bridge, editor/collab | High | All UI surfaces and stored layouts | Hard | Rejected |
| B. OpenUI syntax compiled to Spec | Parser, prompt, mapping layer | Medium | Authoring/AI only | Medium | Rejected: positional props + overlapping semantics |
| C. Restricted JSX-like compiler to Spec | Parser/compiler, optional seed tooling | Medium | Authoring only if kept out of runtime | Easy | Preferred if a text syntax is pursued |
| D. Keep JSON; improve incremental AI patches | Patch tool, prompt/context, editor diff | Low–medium | AI editor only | Easy | Do first / alongside C |

OSS precedent: OpenUI itself contrasts its compact language with JSON-based renderers such as
JSON-Render and A2UI ([OpenUI introduction](https://www.openui.com/docs/openui-lang)); this
repo's json-render already provides the schema/catalog + registry + JSON Spec contract that
Noname depends on. The bounded authoring compiler is closer to established compile-to-data
tooling than to introducing a second runtime.

## Pilot if a text syntax is pursued

Scope: a restricted JSX-like parser/compiler owned outside the renderer. Convert three existing
layouts — `loginSpec`, `adminIntegrationsSpec`, and `accountCommunicationPrefsSpec` — and compare:

- emitted `Spec` equivalence and catalog validation against the originals;
- line count and tokens before/after;
- whether element ids and children survive unchanged;
- readability and edit reliability for the AI editor;
- parser/compiler maintenance cost and failure modes.

Fail condition: if the syntax needs escaping, unstable ids, or semantic translation that makes a
layout harder to edit than the current TS/JSON, stop and keep JSON. Do not add a second format
without a measured win.

Out of scope for the first step: replacing json-render, an OpenUI runtime, and letting tenant
layouts execute arbitrary JSX/JavaScript.

## Evidence and limits

This record is documentation-only: no code, schema, prompt, catalog or stored format changed, so
no build or test gate was run. The evaluation inspected the external OpenUI Lang introduction,
specification and architecture pages on 2026-12-14, plus the repository paths linked above.

## Related

- [OpenUI Lang introduction](https://www.openui.com/docs/openui-lang)
- [OpenUI Lang specification](https://www.openui.com/docs/openui-lang/specification)
- [OpenUI Lang architecture](https://www.openui.com/docs/openui-lang/architecture)
- [Earlier dual-format note](../2026-05-23/FINDINGS.md#L127-L147)
