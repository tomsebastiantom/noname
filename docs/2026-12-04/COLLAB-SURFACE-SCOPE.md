# Collab is opt-in by surface (2026-12-04)

**Status:** decided and implemented. **Clarifies** a status row rather than superseding a rule:
[COLLAB-FEATURE-INVENTORY.md:137](../2026-08-06/COLLAB-FEATURE-INVENTORY.md) records *"Props panel wiring — `contentDocumentId` passed for collab room name —
Live"*, which names the intended surface but states no rule about the others.

## The rule

A rich-text field opens a collaboration room only when the surface rendering it **asks** for one:

```
shouldEnableCollab({ collab, contentDocumentId, fieldKey })
  = collab === true && contentDocumentId.trim() !== "" && fieldKey.trim() !== ""
```

`collab` is an explicit prop. Only `editor/components/panel/PropsPanel.tsx` passes it. The admin content **edit** form
(`admin/components/content/content-entry-editor.tsx`) passes `contentDocumentId` and no `collab`, so it renders the solo editor: no ticket mint, no socket.

## What was wrong

The gate was `Boolean(contentDocumentId && fieldKey)` — *"the field knows its address"*. That is a property of the field, not an intention of the surface, so every
surface that passed a document id opened a room.

It arrived with the feature, in `570a52f2` ("fix: live collab and agent collab", 2026-08-06), which created the hook, wired the props panel **and** passed
`contentDocumentId={selectedId}` into the admin entry editor — the shared field component needs the id for the props panel, so the admin path received it too, and
its presence became the switch.

Observed, with the caveat that each claim below is what the logs actually show:

- The edge log recorded repeated `GET /api/collab/richtext/ws/… 101 Switching Protocols` upgrades with no user collaborating — **one room per collab-enabled
  field**, re-opened when the editor remounts (the hook's deps are stable, so a remount, not every render, was what re-opened them).
- The admin **create** form never passed `contentDocumentId`, so it never opened a room. Only the edit form did.
- User-visible symptom: in the admin panel, switching tabs appeared to "open" things — work the surface never asked for.

## What this is not

It is **not** established that collab caused the local `wrangler`/`workerd` crash of 2026-12-04. What is recorded:

- the dev edge exited 1 behind a Workers-SDK error banner ("If you think this is a bug…"), and the same session earlier logged
  `kj::Exception … SQLITE_BUSY` from workerd;
- [FINDINGS-STATUS.md:291](../2026-11-28/FINDINGS-STATUS.md) records the crash happening *"after a WS upgrade, roughly every 10 minutes"*;
- `packages/workers/wrangler.toml` binds KV and R2 — there is **no** `durable_objects` block, so "Miniflare's Durable-Object SQLite state" is not where this crash
  comes from, and an earlier draft of this note said so wrongly.

Conclusion: **cause not established.** Collab's upgrade churn sits on the path that precedes the crash, which makes it a plausible contributor and not a proven
one; a second `wrangler dev` sharing `.wrangler/state` is likewise a hypothesis with no artifact in this repo. The scope defect above is ours; the crash is neither
claimed as ours nor dismissed.

## What guards it

- `collab-scope.ts` — the predicate, in its own module. It used to live in `use-rich-text-collab.ts`, which imports yjs, y-websocket, y-indexeddb and the TipTap
  extensions, so a pure predicate dragged the whole collaborative stack into its test.
- `collab-scope-guard.test.ts` — a rule about **files**, deliberately strict: a file either may mention `collab` (it implements or relays the opt-in) or it must
  not mention it at all. The first version matched specific shapes and review found four ways past it (one-line tag, object literal, spread, renamed local); a
  deny-all-mentions rule has no shapes to enumerate. Mutation-checked: injecting `collab` into the admin entry editor fails it.

What it still cannot see, stated rather than implied: a value that arrives already-named from elsewhere (a prop called `collaborating` mapped onto `collab` inside an
allowed file), and generated code. Closing that needs a render-level test with `y-websocket` mocked; the cost is mounting TipTap in jsdom for a shape nobody writes
today, so it is a recorded gap, not a claimed guarantee.
