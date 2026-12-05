# Test infrastructure: the DOM layer we do not have (2026-12-04)

**Status:** observation + plan. **Not a defect, not urgent, nothing is blocked.** This is filed as a nice-to-have so the gap is
recorded where the next person looks, instead of being rediscovered by surprise.

## What exists today

| layer | where it runs | what it covers |
|---|---|---|
| unit + integration | `vitest`, node environment, whole workspace | domain logic, adapters against real Postgres/Redis, contracts, guards |
| architecture guards | `vitest`, node environment | layering, boundary casts, path literals, publishers, the collab scope rule |
| live verification | DSH sidebar browser + the `browser_*` tools | the running stack, by hand, per change (see `HANDOFF.md`) |

Everything above runs in **node**. There is no DOM in any test process.

## The gap

The client package has **no DOM/component test layer**: no `jsdom`, no `happy-dom`, no `@testing-library/react`, and therefore no test has ever
mounted a React component. Consequences:

- **Prop wiring is only checked statically.** The collab scope guard (`collab-scope-guard.test.ts`) is a rule about *files mentioning* an opt-in.
  A surface that opts in **without naming it** — a spread, or a wrapper mapping `wantsLiveEditing → collab` inside an allowed file — passes it.
  See [`COLLAB-SURFACE-SCOPE.md`](./COLLAB-SURFACE-SCOPE.md), which states this limit rather than implying proof.
- **Render-time behaviour is untested by construction:** a component that opens a socket, fetches on mount, or traps focus has no test that would
  notice. Live verification is the only check, and it is manual.
- **The renderer boundary is where several past defects lived** (a collab room opened in admin; a loading placeholder that jumped the layout), so
  this is a gap in the layer where the bugs actually were — not a general "more tests would be nice".

## What it would buy, and cost

Buys: assertions like *"the admin field renders the editor with no collab opt-in"* and *"the panel shows a skeleton, not a text placeholder"* —
render-level facts no static rule can express.

Costs: two dev dependencies (`@testing-library/react` + a DOM implementation), a vitest project/environment split so node tests stay fast, and a
convention for what belongs in a component test (behaviour, never markup snapshots). Small, one-time.

## Options — with the libraries the ecosystem actually uses

1. **`@testing-library/react` + `jsdom`** — the default choice in React OSS; queries by role/text, so tests survive refactors. Heaviest of the
   three at startup, most familiar to contributors.
2. **`@testing-library/react` + `happy-dom`** — drop-in, faster start-up than jsdom, occasionally missing an API jsdom has. Good default for a
   suite that will stay small.
3. **`@vitest/browser` with Playwright** — real browser, real layout; the only option that can honestly test CSS-driven behaviour (our loading
   placeholder's height jump is exactly that). Slower and needs a browser in CI; worth it only if the visual surface becomes a tested concern.
4. **`msw`** — for mocking HTTP at the network boundary rather than stubbing modules. Pairs with any of the above; only needed once component tests
   start fetching.

**Recommendation:** option 2 (`@testing-library/react` + `happy-dom`) when this is picked up — fastest to run, enough for prop wiring and
"loading vs loaded" assertions. Escalate to option 3 only if a real layout bug needs proving. Do **not** mount TipTap: it tests TipTap, not our
decisions, and it is slow and brittle.

## When to pick it up (triggers, not dates)

- the next defect whose cause is a **prop wiring** decision, or
- the next time someone changes the rich-text field's props, or
- whenever a second client-side rule needs guarding beyond "this file mentions X".

Until then the collab rule stays guarded statically, and this note stays the record of why that is a limit rather than a proof.

## What we deliberately will not do

- No snapshot tests (they assert markup, not behaviour, and die on every restyle).
- No TipTap mount in jsdom.
- No component-test layer bolted on to chase a hypothetical regression: the shape it would catch requires deliberate indirection, and the honest
  answer is to fix that when it happens.
