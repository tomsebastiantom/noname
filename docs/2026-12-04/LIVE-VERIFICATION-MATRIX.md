# Live verification matrix — thorough by wave, not just 6/6

**Status:** binding for every wave. **Owner:** the coordinator (lanes return a `GATE REQUEST`).
**Companions:** [AGENT-OPERATING-CONTRACT](../AGENT-OPERATING-CONTRACT.md) §6a · [AGENT-CONTROL-PLANE](AGENT-CONTROL-PLANE.md) §6 · [LANE-PLAN](LANE-PLAN.md) §8.

The core gate `node scripts/verify-ui.mjs` proves **6 paths**. That is the automated regression floor, not the
live check. Live verification is the coordinator driving the **DSH sidebar browser** on the merged build and
seeing the feature work as its RFC describes. A wave that added structure — routes, domains, contracts, a new
surface — is verified by walking **every surface it touched plus the adjacent surfaces it could break**. A
skipped walk is not a pass.

## Three levels, three jobs

| Level | When | What | Cost |
|---|---|---|---|
| **Regression** | after **every merge** to `main` | `node scripts/verify-ui.mjs` → **6/6** on the merged SHA (restart first if boot/auth/storage/contracts/edge changed) | seconds |
| **Live walk** | after every merge, **after** regression | the coordinator drives the **DSH sidebar browser** and performs the RFC's acceptance for the merged surface: URL, action, what the user sees, screenshot + snapshot | minutes |
| **Matrix** | at the **wave boundary**, and for any merge touching a shared/reserved surface | core paths + every touched surface + neighbours, all in the DSH browser (this document) | longer |

The regression answers "is the app still alive after this merge?". The live walk answers "does the thing we just
built actually do what the RFC says?". The matrix answers "do all the surfaces this wave touched still work?".

**The live walk is the evidence of record.** The headless script is regression, not a fallback and not live proof;
it can be green while a permission panel is denied or a layout is wrong. A live walk never replaces a test, and a
test never replaces the live walk.

---

## 1. Core paths (the smoke, every merge; also every wave)

`node scripts/verify-ui.mjs` drives the six paths below in one browser context after the API health probe. It
fails, never skips: a missing browser, an unreachable stack or a mismatch exits non-zero and writes a trace +
screenshot under `.playwright-mcp/e2e-artifacts/`.

| # | Path | Pass means |
|---|---|---|
| 1 | `http://yogastore.localhost:5173/` storefront | seeded content renders (hero + product) |
| 2 | Login (`admin@zitadel.localhost` / `NonameAdmin1!`) | lands signed-in, no loop |
| 3 | `/admin` overview | shell renders with the role-gated nav |
| 4 | `/admin/content` | content types + an entry list load |
| 5 | Visual editor (from a page's Edit affordance) | canvas renders, props panel opens |
| 6 | `/admin/orders` | orders list loads (empty is a pass if the demo has none) |

`node scripts/verify-ui.mjs` must print **6/6**; additionally record the URL and what was seen for each.

## 2. Surface catalogue (walk the ones the wave touched)

### Public
| Surface | Where | Walk |
|---|---|---|
| Storefront home | `/` | hero, products, footer |
| Product detail | product card → detail | price, image, add-to-cart |
| Cart / checkout | `/cart`, checkout | totals, provider handoff (or the coded error) |
| Published form | `/f/<slug>` | render, submit, confirmation |
| Preview host | `preview.<slug>` or `/preview/enter` | preview byte differs from live, exit returns live |

### Admin
| Surface | Where | Walk |
|---|---|---|
| Overview | `/admin/` | role-gated tiles/nav |
| Pages | `/admin/pages` | list, edit affordance, publish state |
| Content | `/admin/content` | types, entries, draft edit |
| Forms | `/admin/forms` | list, create, publish, submissions |
| Layouts | `/admin/layout` | catalogue renders, edit opens |
| Orders | `/admin/orders` | list, detail, refund state |
| Auth settings / login appearance | the nav items | provider list, save round-trip |
| Integrations | the nav item | provider rows, connected state |
| Team / content access | the nav items | members, role edits |
| Agents | the nav item | task list, budget panel |
| Audiences | the nav item | list, members, preview picker |
| Observability | the nav item | traces/flags reads |
| Account security | the nav item | session/preferences |
| Platform console | `/admin/platform` | guard: non-operator is refused |

### New surfaces by wave (add when built)
| Wave | Surface | Walk |
|---|---|---|
| 1 | Forms logic (B1) | conditional field: visible branch accepted, hidden-field answer rejected, renderer agrees |
| 1 | Reports datasets (C1/C2) | export each new dataset → CSV headers/rows match source |
| 1 | Release detection (E1) | promote with one changed + one unchanged gate → unchanged shows `skipped` + reason |
| 2 | Workflow consumer (A1) | send→wait→switch run; timeline shows the skip reason |
| 2 | Forms upload/payment (B2) | upload via ticket; checkout payment; partial row completes |
| 2 | Preview toolbar/share (D1/D2) | locale/segment/revision switch; share link + approval |
| 3 | Workflow builder (A2) | author send→wait→switch without JSON; history answers the four questions |
| 3 | Agent drafts (F1/F2) | draft diff/apply; kill switch stops the next step |
| 3 | Tenant surface (G1/G2) | slug change + edge KV purge; one boot request |
| 4 | Machine retirement (A5) | checkout on the inline driver; p95 recorded; no machine row |
| 4 | Forms distribution (B3) | iframe submit; closed form refuses; ops filter |
| 4 | Release diff/topology (E2/E4) | differential verdict; kustomize build |
| 5 | Workflow SDK (A3) | one capability call with a scoped token |
| 5 | Preview comments/trace (D3/D4) | comment on a section; decision trace |
| 5 | Progressive delivery/eval (E3/E5) | bundle pointer; eval scale limit recorded |
| 6 | Forms AI (B4) | sentence → draft → publish gate |
| 6 | Collab dedupe (D17) | two tabs collaborate; admin form opens no room |
| 6 | Signup (G3) | sign up → provision → first login → storefront |

## 3. Selection rule per wave

1. Core paths: always.
2. Every surface a merged lane touched: always.
3. Every surface that shares a contract, route, boot path, auth path or storage port with a merged lane: always.
4. If the wave changed boot, auth, storage, permissions, contracts or the edge: walk the **whole catalogue** once,
   not just the touched rows — those are the changes that break something else.
5. A change to a *presentation-only* surface may scope its walk to that surface, but the core paths still run.

## 4. Evidence (what counts)

For each walked surface record, in `.dsh/run-state.json` and the lane handoff:

```
surface | URL | action | expected | seen | pass/fail | screenshot/artifact path
```

- A screenshot or the exact visible text; "looks fine" is not evidence.
- A failure is recorded with the console/network line that proves it, and the wave does not pass.
- A 504 is the edge worker: restart once, rerun, and record the restart. A repeated 504 is a defect.
- A walk that could not run is recorded as **not run** with the reason; it is never reported as a pass.

## 5. Cost controls (reduce cost, never coverage)

- **smoke after every merge** (6/6, seconds); **matrix at the wave boundary** (minutes), not three matrices per
  wave;
- one stack, one browser session, walks batched by surface family (public → admin → editor);
- core 6/6 first: if it fails, stop and fix before the matrix;
- risk tiers: scoped checks per lane, full suite per wave, live matrix at the wave boundary and before any
  boot/auth/storage/contract change merges;
- deterministic seed + reset so a walk is repeatable;
- the matrix is the checklist: do not re-derive it per round.
