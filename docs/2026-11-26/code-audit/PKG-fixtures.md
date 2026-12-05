> **CLOSED AUDIT — deprecated 2026-12-04.** This document belongs to the code-quality audit programme, now closed.
> Do not pick work from it, do not reopen findings, and do not treat its status as current.
> Final state and rules: `docs/AUDITS-CLOSED.md` · current backlog: `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.

---

# `@noname/fixtures` — audit

> **Scope:** 3 non-test modules, 123 lines (110 of them the spec literals), 0 tests. **Date:** 2026-11-26.
> **Status:** analysis only; no code changed.
> Read with: [rubric](01-SEVERITY-RUBRIC-AND-TAXONOMY.md) · [root causes](02-SYSTEMIC-ROOT-CAUSES.md)

## 1. Contract — what this package is for

Four immutable `json-render` **email specs** — the layout of the welcome, agent-task-complete, form-submitted and
form-confirmation notifications — shared so a test and a seeded database render the same email.

| Module | Lines | Contents |
|---|---|---|
| [index.ts](../../../packages/fixtures/src/index.ts:1) | 7 | Doc comment stating the rules; `export {}` — exports nothing |
| [notifications/index.ts](../../../packages/fixtures/src/notifications/index.ts:1) | 6 | Re-exports the four specs |
| [notifications/email-specs.ts](../../../packages/fixtures/src/notifications/email-specs.ts:1) | 110 | `welcomeEmailSpec`, `agentTaskCompleteEmailSpec`, `formSubmittedEmailSpec`, `formConfirmationEmailSpec` |

**Stated contract** ([index.ts:2-5](../../../packages/fixtures/src/index.ts:2)): "immutable data and deterministic
builders only. They must not read the environment, perform I/O, or import runtime packages." **Verified:** the package
has **0** dependencies (`package.json:16-18`), and its three files import nothing at all.

**Is it a duplicate of `@noname/seeding`?** No — the dependency runs the other way. Seeding imports
`@noname/fixtures/notifications` ([platform/index.ts:16](../../../packages/seeding/src/profiles/platform/index.ts:16)) and
writes the specs into `notification_email` documents
([platform/index.ts:384-445](../../../packages/seeding/src/profiles/platform/index.ts:384)). Fixtures holds *content*
(the spec literals); seeding holds *the act of applying them*. Two packages, one concern: **the only reason fixtures
exists is to be a payload that both a test and the seeder can name.**

**Why it exists separately, and is it test-only? No.** Count of importers by kind — **6 files**, from
`grep -rn "@noname/fixtures" packages`:
**1** production consumer (`seeding/profiles/platform/index.ts:16`) and **5** test files, all in
`packages/server/src/domains/notifications/` (`service.test.ts`, `broadcast.test.ts`, `broadcast-batch.test.ts`,
`fatigue-notify.test.ts`, `email-template.test.ts`). So the package is **83% test-only and 17% production**, and the two
roles are why it lives in neither `seeding` nor the server tests.

## 2. Findings

| ID | Sev | Class | Smell | Evidence | Root cause |
|---|---|---|---|---|---|
| `FIX-01` | S2 | AX | Ambiguous ownership — one payload, two manifests, two lifecycles | [package.json:16-18](../../../packages/fixtures/package.json:16) | RCF-1 |
| `FIX-02` | S3 | SM | Comments as deodorant — doc comments contradict the seeded keys | [email-specs.ts:52-55](../../../packages/fixtures/src/notifications/email-specs.ts:52) | RCF-2 |
| `FIX-03` | S3 | DX | Dead code — the `.` entry point exports nothing and no test covers the specs | [index.ts:7](../../../packages/fixtures/src/index.ts:7) | RCF-3 |
| `FIX-04` | S4 | SM | Duplicated code — four copies of the same 5-element email frame | [email-specs.ts:2-21](../../../packages/fixtures/src/notifications/email-specs.ts:2) | RCF-4 |

**Severity counts:** S1 × 0, S2 × 1, S3 × 2, S4 × 1.

## 3. Findings in detail

### `FIX-01` — The same module is a devDependency of one package and a runtime dependency of another
- **Symptom:** a packaging or bundling change behaves differently depending on which package you look at. If
  `@noname/fixtures` is ever pruned as dev-only for a production install (`pnpm install --prod`, a Docker stage, a
  bundled server image), `seed:demo` breaks — while every server test still passes. No manifest says which answer is
  intended.
- **Evidence:** `packages/server/package.json:84` lists it under **devDependencies**; `packages/seeding/package.json:19`
  lists it under **dependencies**. The code agrees with both: 5 server test files import it, and one non-test file does
  ([platform/index.ts:16](../../../packages/seeding/src/profiles/platform/index.ts:16)). Count: **1** production
  importer, **5** test importers, **2** contradictory classifications.
- **Root cause:** RCF-1 — the dependency classifier is "who imports me", and this package's answer is "almost only
  tests", so the server manifest was written for the majority and seeding for the minority. Nothing in the repository
  states whether fixtures is test scaffolding or seed data, so both readings are defensible and the manifests disagree.
- **Impact now:** no user-visible failure today (`pnpm` in this repo never prunes workspace devDependencies), but the
  package is un-shippable without a decision: a deployment that copies only `dependencies` of `@noname/seeding` gets the
  specs and one that copies the server's gets the tests only.
- **Impact at 10×:** the first containerized or `--prod` install will fail on a demo seed with a module-resolution error
  whose cause is a manifest four directories away.
- **Fix:** decide the role and make the manifests match. Recommended: keep it a **runtime** dependency of
  `@noname/seeding` (it *is* seed content) and a **devDependency** of `@noname/server` (it *is* test data there) — but
  write that down in a two-line `packages/fixtures/README.md` and enforce it (see §5.1). The alternative — move the four
  specs into `@noname/seeding` and have the server tests import seeding — is worse: it makes tests depend on a package
  that opens network connections.
- **OSS precedent:** Symfony's `doctrine-fixtures` and Rails' `db/seeds.rb` + `test/fixtures` split draw exactly this
  line and name both sides: fixtures live in the test namespace *and* are declared dev-only, while seed data is a
  separate, shipped artifact. The lesson is that the *naming* does the work — one package cannot be both.
- **Effort / risk:** S / low; **Depends on:** none.
- **Do not:** move `@noname/fixtures` to `dependencies` of `@noname/server`. That makes every server image carry test
  data to satisfy one test-only import.

### `FIX-02` — The doc comments name triggers that the seeder does not use, so a reader wires the wrong key
- **Symptom:** a developer who reads the fixture — the file whose whole purpose is to be the reference — and sets
  `settings.confirmationTrigger` to the value it documents gets no confirmation email, because the seeded template's key
  is the hyphenated trigger, not the dotted name in the comment.
- **Evidence:** [email-specs.ts:52-55](../../../packages/fixtures/src/notifications/email-specs.ts:52) documents the
  operator alert as "Trigger `form.submitted` resolves to this template by key"; the seeder stores
  `template_key: "form-submitted"` and comments that "the key must be the trigger"
  ([platform/index.ts:399-405](../../../packages/seeding/src/profiles/platform/index.ts:399)).
  [email-specs.ts:86-88](../../../packages/fixtures/src/notifications/email-specs.ts:86) documents
  `settings.confirmationTrigger = "form.confirmation"`; the seeded form sets `confirmationTrigger: "form-confirmation"`
  ([platform/index.ts:704](../../../packages/seeding/src/profiles/platform/index.ts:704)). Count: **2 of 4** specs carry a
  trigger documented in a form that does not resolve (`form.submitted`, `form.confirmation` versus `form-submitted`,
  `form-confirmation`).
- **Root cause:** RCF-2 — the fixture is the last place in the repo that knows the trigger vocabulary, and it is the one
  place nothing executes. The seeder restates the mapping in a comment instead of importing the key, so the two copies
  of the vocabulary drifted with no mechanism to notice.
- **Impact now:** the documented path silently fails (`notification_email` resolves by exact `template_key`). The
  failure is a missing email, which is invisible in a demo and indistinguishable from "notifications are broken".
- **Impact at 10×:** the trigger vocabulary is the extension point for every future notification; if the reference file
  is wrong, every integrator's first attempt is wrong.
- **Fix:** export the keys from the fixture beside the specs — `export const NOTIFICATION_TEMPLATES = [{ key:
  "form-submitted", trigger: "form.submitted", spec: formSubmittedEmailSpec }, …]` —, have the seeder iterate that
  array instead of its own literal ([platform/index.ts:385-413](../../../packages/seeding/src/profiles/platform/index.ts:385)),
  and have the comment reference the exported constant. Invariant: *the key, the trigger and the spec are one record, so
  no prose can disagree with the data.*
- **OSS precedent:** Laravel's notification classes declare the template/mail key on the class, and the mailer looks it
  up by that constant; nobody writes the key twice. **Effort / risk:** S / low; **Depends on:** none.
- **Do not:** fix the comments to say `form-submitted`. The next field will drift the same way.

### `FIX-03` — The package's entry point exports nothing and the specs have no test
- **Symptom:** `import { … } from "@noname/fixtures"` silently yields an empty module, so a consumer has to know the
  `./notifications` subpath exists. Nothing checks that the four specs are valid json-render documents, so a typo in an
  element's `type` or a `$state` path reaches a seeded database and fails at render time.
- **Evidence:** [index.ts:7](../../../packages/fixtures/src/index.ts:7) is exactly `export {};`, yet
  `package.json:8` maps `"."` to it — a public entry point that exports nothing. The `./notifications` subpath
  ([package.json:9](../../../packages/fixtures/package.json:9)) is the only usable one. **0** test files exist in the
  package, and the 5 server test files that import a spec assert on the *notification service*, not on the spec being a
  valid document (they pass it as input). All four specs are hand-written literals of the same shape — see `FIX-04`.
- **Root cause:** RCF-3 — a data-only package has no executable contract, so nothing distinguishes "a valid fixture" from
  "a JSON blob of the right type". The `"."` export was added by convention and never filled.
- **Impact now:** the only validation of these specs happens after they are written into `documents` and rendered by the
  edge — i.e. in the demo, by a human noticing a broken email. The empty `"."` export costs one confusing import.
- **Impact at 10×:** email templates are tenant-editable content; the fixtures are the reference copy every tenant's spec
  is cloned from, so an invalid reference propagates.
- **Fix:** (1) delete the `"."` export from `package.json` (or re-export the four specs from `index.ts` — either is
  coherent; the current half-and-half is not). (2) Add `src/notifications/email-specs.test.ts` asserting each spec is a
  tree whose every element has `type` and `props`, that `root` names an existing element, and that every child id
  exists — ~25 lines, no dependency, and it fails on the class of typo that currently reaches production.
- **OSS precedent:** Storybook's fixtures and `@testing-library`'s example data live with a test that renders them;
  Terraform's `terraform test` validates example modules for the same reason. **Effort / risk:** S / low; **Depends on:** none.
- **Do not:** add a JSON-Schema dependency to validate four literals — the structural assertions above are sufficient and
  keep the package dependency-free, which is its stated contract.

### `FIX-04` — Four copies of the same five-element email frame
- **Symptom:** every spec repeats the identical `html → head → preview → body → container → children` wrapper, so adding
  a house-style element (a footer, a preheader band) means editing four files, and the copies have already diverged in
  their `$fallback` defaults (`"there"` versus `"Hi"`; `"our store"` versus `""`).
- **Evidence:** the frame appears verbatim at
  [email-specs.ts:2-21](../../../packages/fixtures/src/notifications/email-specs.ts:2),
  [23-50](../../../packages/fixtures/src/notifications/email-specs.ts:23),
  [56-83](../../../packages/fixtures/src/notifications/email-specs.ts:56) and
  [89-113](../../../packages/fixtures/src/notifications/email-specs.ts:89) — **4 copies**, each 5 envelope elements, all
  structurally identical; only `container.children` differs. Counted fallbacks: `"/name"` uses `"there"` in
  `welcomeEmailSpec` and `"Hi"` in the other two that reference it.
- **Root cause:** RCF-4 — the specs are written as finished documents rather than composed from a frame function, so the
  shared part is duplicated by construction and every new template re-copies it.
- **Impact now:** small (110 lines), and the divergence is harmless today because each `$fallback` is only read when the
  variable is absent.
- **Impact at 10×:** at 20 templates the frame is 20 copies and a house-style change is a 20-file edit — the exact
  "shotgun surgery" this audit's catalogue names.
- **Fix:** one builder — `emailFrame({ preview, blocks }: { preview: string; blocks: Element[] })` returning the 5-element
  envelope with `container.children = blocks` — and rewrite the four specs as `emailFrame({ preview: "Welcome", blocks:
  [text(...), text(...)] })`. Keep the exported names and `as const` shapes unchanged so `seeding` and the 5 server
  tests need no edit. Invariant: *the envelope exists once; a template is only its blocks.*
- **OSS precedent:** React Email's `<Html><Head/><Preview/><Body/><Container/></Html>` composition is exactly this
  frame, and its templates are the differing children — the pattern here is a data-literal version of a component tree.
- **Effort / risk:** S / low; **Depends on:** `FIX-03` (the test comes first, so the refactor is provably
  behaviour-preserving).
- **Do not:** also parameterise the `$state` paths (`/name`, `/form_title`) — they are the integration point with the
  notification service's variable map and making them generic would hide the contract.

## 4. What is already right (protect it)

- **The dependency-free contract holds.** 0 dependencies, 0 imports across 3 files — the stated rule
  ([index.ts:3-5](../../../packages/fixtures/src/index.ts:3)) is satisfied and should stay that way; every fix above is
  achievable without adding one.
- **Shared-by-test-and-seed is a real benefit, not an accident.** `agentTaskCompleteEmailSpec` being the *same object* in
  `service.test.ts` and in the seeded row is why the notification tests exercise the layout an operator actually gets.
  Splitting per-consumer would lose that.
- **`as const`** on all four specs gives literal types to `type`/`props`, which is what would let a compile-time check
  (rather than `FIX-03`'s runtime test) catch an invalid element later.
- **The specs already carry their own documentation** of which variables each renders (`formSubmittedEmailSpec`
  documents `form_title`/`respondent`,
  [email-specs.ts:52-55](../../../packages/fixtures/src/notifications/email-specs.ts:52)) — the variable contract should
  be moved next to that, not invented anew.

## 5. Enforcement (make it stay fixed)

1. **`packages/fixtures/README.md`** (new, 2 lines): "Runtime dependency of `@noname/seeding`; devDependency of
   `@noname/server`. Data only — no imports, no env, no I/O." Plus a check in `scripts/check-package-roles.ts` (or the
   existing workspace lint) that asserts the two manifest entries match it — that is what makes `FIX-01` stay decided.
2. **`packages/fixtures/src/notifications/email-specs.test.ts`** (new): for each spec — `root` names an element that
   exists; every `children` id exists; every element has `type` and object `props`; no element references a `$state` path
   absent from that spec's documented variable list. Fails `FIX-03` and any hand edit that breaks the frame.
3. **`packages/fixtures/src/notifications/triggers.test.ts`** (new, after `FIX-02`): assert
   `NOTIFICATION_TEMPLATES.map(t => t.key)` equals the `template_key`s the seeder writes, by importing the seeder's
   exported list. Fails the moment a comment and a key disagree again.
4. **`package.json` gate:** remove `"."` from `exports` unless `index.ts` exports something — a 3-line assertion in the
   same test file (`expect(Object.keys(await import("../index.ts")).length)` when `"."` is mapped).
5. **Do not** add a snapshot test of the whole spec JSON. It would lock in the frame duplication `FIX-04` removes.

## 6. Not verified

- **Whether the specs render correctly through the edge/email path.** All four are valid *inputs* by inspection; whether
  `@json-render/react-email` has a component for every `type` used (`Html`, `Head`, `Preview`, `Body`, `Container`,
  `Text`, `Heading`) was not executed. One-step check: send `welcomeEmailSpec` through
  `POST /api/notifications/test` (or render it in a server test with the real email renderer) and inspect the HTML.
- **Whether the `$template` form in `formConfirmationEmailSpec`
  ([email-specs.ts:104-108](../../../packages/fixtures/src/notifications/email-specs.ts:104)) is supported by the
  renderer** — it is the only spec using `$template` instead of `$state`, and there is a `biome-ignore` on the line,
  which suggests the author was unsure. Not exercised.
- **Whether any installed deployment prunes devDependencies** (which is what would turn `FIX-01` from a latent
  inconsistency into an outage). Not checked: no Dockerfile or deploy manifest in this repository was inspected for a
  `--prod` install.
- **The exact import count.** `grep -rn "@noname/fixtures" packages` → 6 files (1 non-test, 5 test); reproduced above.
