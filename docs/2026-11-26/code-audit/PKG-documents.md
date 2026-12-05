> **CLOSED AUDIT — deprecated 2026-12-04.** This document belongs to the code-quality audit programme, now closed.
> Do not pick work from it, do not reopen findings, and do not treat its status as current.
> Final state and rules: `docs/AUDITS-CLOSED.md` · current backlog: `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.

---

# `@noname/documents` — audit

> **Scope:** 15 non-test modules, 2,097 lines (24 tracked files / 2,919 lines including 9 colocated tests).
> **Date:** 2026-11-26. **Status:** analysis only; no code changed.
> Read with: [rubric](01-SEVERITY-RUBRIC-AND-TAXONOMY.md) · [root causes](02-SYSTEMIC-ROOT-CAUSES.md)

## 1. Contract — what this package is for

The CMS **wire vocabulary** plus the pure functions over it: a content type's shape, a document ref, a rich-text
document, a form definition, a login-branding overlay. It is the cross-runtime boundary between `@noname/client`
and `@noname/server`, deliberately isomorphic — the role `@noname/auth` plays for identity.

| Owns (verified) | Must never own ([README.md:17-26](../../../packages/documents/README.md:17)) |
|---|---|
| `ContentFieldSchema`/`ContentTypeSchema` ([schema.ts:16-32](../../../packages/documents/src/schema.ts:16)), `DocumentRef` + parsing ([refs.ts:1-37](../../../packages/documents/src/refs.ts:1)), rich-text model + render ([richtext.ts:1-131](../../../packages/documents/src/richtext.ts:1)), locale/label rules ([locale.ts:1-48](../../../packages/documents/src/locale.ts:1)), search flattening ([content-search.ts:1-69](../../../packages/documents/src/content-search.ts:1)), form contract ([forms.ts:1-733](../../../packages/documents/src/forms.ts:1)), catalog remote pointer ([manifest.ts:1-14](../../../packages/documents/src/manifest.ts:1)) | DB, storage, Drizzle · HTTP routes, Hono · React components · generic string helpers (`@noname/shared`) · auth, JWT |

**Who imports it:** 40 non-test files (`git ls-files "packages/*/**/*.ts*"` filtered by
`Select-String '@noname/documents'`, tests excluded) — **16** client, **19** server, **3** extensions, **1**
layout-defaults, **1** workers (`bot-ssr.ts`, via `./richtext-html`). Highest fan-in of any non-server package;
**12 of the 19** server importers sit outside `domains/documents` (`bootstrap.ts`; `agent/collab` ×3; `collab`;
`edge`; `forms` ×4; `notifications`; `tenant`) — a *shared kernel*, not a server domain.

**Boundary against `domains/documents` (63 files / 6,335 lines).** Package = **value layer**; server domain =
**lifecycle layer**. The split is real and load-bearing, not a split brain: the domain re-exports the types
([ports.ts:72](../../../packages/server/src/domains/documents/ports.ts:72)) and `shared/locale.ts:4-7` /
`shared/content-search-meta.ts:1-12` are delegation shims. The one failure is `manifest.ts` (`DOC-02`).

**Is it isomorphic in fact? Yes — verified, not assumed.** Every import in the package (35 matches,
`Select-String '^import '`) resolves to `zod`, `@noname/shared` or `./`: **0** imports of `node:*`, `fs`, `crypto`,
`drizzle`, `hono`, `react`, `@noname/server`, and `package.json:16-19` declares only those two. **No S1 layering
break exists here** — that property is the package's main asset.

## 2. Findings

| ID | Sev | Class | Smell | Evidence | Root cause |
|---|---|---|---|---|---|
| `DOC-01` | S1 | DDD | Missing value object — no schema version | [schema.ts:30-32](../../../packages/documents/src/schema.ts:30) | RCD-1 |
| `DOC-02` | S2 | AX | Duplicated source of truth | [manifest.ts:8-14](../../../packages/documents/src/manifest.ts:8) | RCD-2 |
| `DOC-03` | S2 | AX | Duplicated source of truth (union re-enumerated) | [schema.ts:2-14](../../../packages/documents/src/schema.ts:2) | RCD-3 |
| `DOC-04` | S2 | SM | Duplicated code, diverged; dead code | [richtext.ts:10-36](../../../packages/server/src/domains/documents/richtext.ts:10) | RCD-4 |
| `DOC-05` | S3 | DDD | Ubiquitous-language drift (two fallback rules) | [locale.ts:13-15](../../../packages/documents/src/locale.ts:13) | RCD-5 |
| `DOC-06` | S4 | DX | Speculative generality — a shared helper nobody shares | [catalog-props.ts:5-14](../../../packages/documents/src/catalog-props.ts:5) | RCD-6 |

**Severity counts:** S1 × 1, S2 × 3, S3 × 1, S4 × 1. Root causes **RCD-1…RCD-6** are stated at their first use
below; each is a candidate for `02-SYSTEMIC-ROOT-CAUSES.md` (RCD-1 and RCD-4 are cross-package).

## 3. Findings in detail

### `DOC-01` — No schema version, so renaming a field makes every existing entry unwritable
- **Symptom:** after a rename, saving any existing entry returns `400 … unknown field '<oldKey>' is not defined in
  the content type schema`, and `GET …/:id/resolve` returns only the new field names — the old value reads as
  deleted. Nothing repairs the rows.
- **Evidence:** the wire type is `{ fields: ContentFieldSchema[] }` and nothing else ([schema.ts:30-32](../../../packages/documents/src/schema.ts:30)); the document's own `version: integer("version").notNull().default(1)`
  ([server schema.ts:70](../../../packages/server/src/domains/documents/schema.ts:70)) is a row-revision counter unrelated to the schema. The write path clones the stored object forward (`deepClone(existingData)`, [content-write.ts:15](../../../packages/server/src/domains/documents/services/content-write.ts:15)) then rejects undeclared keys ([validator.ts:126-130](../../../packages/server/src/domains/documents/validation/validator.ts:126)), failing at [content-write.ts:184](../../../packages/server/src/domains/documents/services/content-write.ts:184); the read path rebuilds from the **current** field list only ([content.service.ts:217-219](../../../packages/server/src/domains/documents/services/content.service.ts:217)), so the old value vanishes instead of erroring. Schema replacement is a blind overwrite ([postgres.ts:55-60](../../../packages/server/src/domains/documents/adapters/postgres.ts:55)) guarded only by key/type presence
  ([content-type-validation.ts:13-27](../../../packages/server/src/domains/documents/services/content-type-validation.ts:13)). `grep -rn "rename\|migrat\|backfill\|schemaVersion"` over the domain → **1** match, the comment asserting the
  opposite ("NO migration", [schema.ts:30](../../../packages/server/src/domains/documents/schema.ts:30)); **0 of 63** domain files hold a data-rewrite path.
- **Root cause:** RCD-1 — `type` binds stored data to a mutable schema by name, so "which shape is this row" is
  unanswerable and a rename is indistinguishable from data loss. *(systemic candidate: every JSON blob validated by
  a mutable row — layouts, forms, machine definitions — shares the hole.)*
- **Impact now / at 10×:** schema change is one-way; the only working change-detector is hand-written in the seed
  script (`SEED-04`), and the admin UI cannot edit content types at all — its empty state says "Register one via
  POST /api/documents/content-types"
  ([content-entry-type-list.tsx:38](../../../packages/client/src/admin/components/content/content-entry-type-list.tsx:38)).
  At 10× one rename is an unrecoverable incident per tenant, found when an editor reports "my product won't save".
- **Fix:** make the schema a versioned artifact: (1) `schemaVersion: number` on `ContentTypeSchema`, with
  `document_types` append-only per `(orgId, name, version)` and `PUT` creating a version rather than overwriting;
  (2) persist `documents.schema_version` so reads *select* a version; (3) one upcaster per hop
  (`documents/upcasters/<type>/v<n>_to_v<n+1>.ts`), lazy on read plus
  `POST /content-types/:name/versions/:v/backfill` with dry-run counts. A rename becomes `{ from, to }` data.
  Invariant: *a stored document is always interpretable* — type+version suffices to build a read model.
  **OSS precedent:** Contentful — a content type carries `version` and a field change affecting existing entries
  requires an explicit field-level migration (rename/delete blocked while data exists); Strapi and Directus keep
  per-field schema snapshots likewise.
- **Effort / risk:** L / med; **Depends on:** `SEED-04` (deleted, not fixed, once this lands); overlaps
  `PKG-server-03`. **Do not:** downgrade the unknown-key check to a warning — that turns a loud 400 into silent
  partial writes and moves the data loss earlier.

### `DOC-02` — `manifest.ts` is not the manifest: the aggregate is duplicated in both runtimes, and both copies claim this package owns it
- **Symptom:** adding a field to the tenant catalog manifest means editing two files in two packages, and forgetting
  one still compiles. Both carry a comment asserting the opposite.
- **Evidence:** `manifest.ts` is 14 lines declaring only the **remote entry** `{ name; url; hash; version }`
  ([manifest.ts:8-14](../../../packages/documents/src/manifest.ts:8)). The manifest proper — `platform`,
  `extensions`, `publishableKey`, `private`, `marketplace` — is declared **twice**, byte-identical, at
  [tenant/ports.ts:6-14](../../../packages/server/src/domains/tenant/ports.ts:6) and
  [catalog-loader.ts:16-24](../../../packages/client/src/catalog-loader.ts:16); both are preceded by "One definition,
  in `@noname/documents`; re-exported so existing imports keep their path"
  ([ports.ts:3](../../../packages/server/src/domains/tenant/ports.ts:3),
  [catalog-loader.ts:13](../../../packages/client/src/catalog-loader.ts:13)) — true of the nested type, false of the
  nine lines below it. Count: **2** `CatalogManifest` declarations, **1** `CatalogManifestRemote`; touched by 4
  server files (incl. `redis-manifest-store.ts`) and `use-app-page-loader.ts:48-56`. **No third definition exists** —
  the catalogue's component props and `document_types.schema` are different concepts that share the word, which
  answers the audit question directly: `manifest.ts` is not the collection/type schema and never was.
- **Root cause:** RCD-2 — deduplication stopped at the nested type; extracting the leaf satisfied the RFC checkbox,
  and the comment recorded intent as state.
- **Impact now / at 10×:** in sync by copy discipline alone, with comments discouraging a check; the late-added
  `publishableKey` ("Public by design",
  [ports.ts:10](../../../packages/server/src/domains/tenant/ports.ts:10)) is exactly where a one-sided edit is a
  security-review question rather than a compile error. At 10× every extension or marketplace entry is a two-file
  change with no test on either side, and drift surfaces on the client as `undefined.length`.
- **Fix:** move `CatalogManifest` and `BuildStatus` into this package beside `CatalogManifestRemote`; both runtimes
  import it; delete both local declarations and both comments; rename the file `catalog-manifest.ts`. Invariant: *a
  wire type crossing the runtime boundary is declared exactly once, in the package both sides already import.*
  **OSS precedent:** Medusa v2's `@medusajs/types` — every DTO crossing a module/HTTP boundary lives in one types
  package and modules import it; none re-declares a DTO locally.
- **Effort / risk:** S / low; **Depends on:** none. **Do not:** generate the type from the server's DB schema — no
  Zod schema exists, and codegen for 9 lines is worse than the duplication.

### `DOC-03` — `FieldType` is enumerated in three codebases and the client's copy has already lost 3 of 12 members
- **Symptom:** a content type with an `enum`, `array` or `mediaList` field cannot be edited in the admin UI — the
  input is silently omitted — so a required one makes entry creation fail with a 400 the UI cannot satisfy. The
  shipped `notification_email` type has such a field (`category`, an enum).
- **Evidence:** declared once with 12 members ([schema.ts:2-14](../../../packages/documents/src/schema.ts:2)); re-listed
  exhaustively as a `switch` in the live validator ([validator.ts:25-73](../../../packages/server/src/domains/documents/validation/validator.ts:25), 12 cases) and selectively in the client
  ([content-entries.ts:104-115](../../../packages/client/src/documents/content-entries.ts:104)) where **8 of 12**
  return true — `mediaList`, `array`, `enum` are absent. That predicate filters the editor
  ([content-entry-editor.tsx:46-47](../../../packages/client/src/admin/components/content/content-entry-editor.tsx:46)),
  the initial-values builder ([content-entry-utils.ts:19](../../../packages/client/src/admin/components/content/content-entry-utils.ts:19)) and the entry page
  ([ContentEntryAdmin.tsx:163](../../../packages/client/src/admin/components/content/ContentEntryAdmin.tsx:163)). The
  uneditable enum is seeded at [demo-content-types.ts:59-66](../../../packages/seeding/src/profiles/platform/demo-content-types.ts:59).
- **Root cause:** RCD-3 — a bare union has no exhaustiveness gate, so each consumer's hand-maintained list quietly
  becomes incomplete.
- **Impact now / at 10×:** user-visible for `enum`; `array`/`mediaList` are legal but latent, so the server accepts
  data the admin cannot author. Every new field type must be added in 3+ places with no compiler help, and the failure
  mode is a missing input, not an error.
- **Fix:** export a behaviour registry instead of a bare union — `FIELD_TYPES = { text: { editor: "text", searchable:
  true, … }, … } as const satisfies Record<FieldType, FieldBehaviour>` — and derive `isEditableField` as
  `FIELD_TYPES[type].editor !== "none"`. `tsc` then fails on any member without a behaviour. Invariant: *the
  vocabulary and its capabilities are one table.*
- **OSS precedent:** WordPress's `WP_Block_Type` registry and Payload CMS's `fieldTypes` map — a field type is a
  registration object (label, validator, cell), never a bare string compared in `if`s, so it cannot be half-added.
- **Effort / risk:** M / low; **Depends on:** none (prerequisite for `PKG-client`'s content editor). **Do not:** add
  the three missing strings to the client list — fixes the instance, keeps the mechanism.

### `DOC-04` — The server keeps a drifted fork of this package's rich-text model plus a second, unreachable validator
- **Symptom:** a rich-text document containing a table is valid in the editor and through the live API but invalid to
  the one module still using the fork; and two modules are named like the content validator, disagreeing about what a
  media ref is — the wrong one being the easier file to find (`documents/validator.ts`, not
  `validation/validator.ts`).
- **Evidence:** [documents/richtext.ts:10-36](../../../packages/server/src/domains/documents/richtext.ts:10)
  re-declares the same six exports as [richtext.ts:4-33](../../../packages/documents/src/richtext.ts:4); the block list
  stopped growing — the package has `"table"`, `"table-row"`, `"table-cell"`
  ([richtext.ts:21-23](../../../packages/documents/src/richtext.ts:21)) while the fork ends at `"code-block"`
  ([richtext.ts:26-27](../../../packages/server/src/domains/documents/richtext.ts:26)). That fork's only importer is
  [documents/validator.ts:3-9](../../../packages/server/src/domains/documents/validator.ts:3), which requires
  `z.object({ assetId })` / `{ entryId }`
  ([validator.ts:55-61](../../../packages/server/src/domains/documents/validator.ts:55)) where the live validator
  accepts `{ documentId }` — the canonical ref, "always the documents table row id"
  ([refs.ts:1-4](../../../packages/documents/src/refs.ts:1)) — at
  [validator.ts:52-58](../../../packages/server/src/domains/documents/validation/validator.ts:52). The two validator
  files are otherwise the same 171 vs 164 lines with identical comments; `contentValidator` is exported by **2**
  modules and imported by **3** files, all from `./validation/validator`
  ([domain.ts:8](../../../packages/server/src/domains/documents/domain.ts:8),
  [service.ts:11](../../../packages/server/src/domains/documents/service.ts:11)), so the stale copy and the fork have
  **0** reachable importers.
- **Root cause:** RCD-4 — extraction by copy-then-abandon: the replacement was added, the superseded modules were left
  in place, and no gate distinguishes "exported" from "reachable", so both copies rotted without a test failing.
  *(systemic candidate.)*
- **Impact now / at 10×:** low at runtime (both unreachable), high as evidence: "duplicate with a divergence" is
  demonstrated, not hypothetical, and the fork matches a ref shape nothing has written since the refactor. At 10× a
  second fork appears the next time someone in the domain finds a local module that "already does this".
- **Fix:** delete `packages/server/src/domains/documents/richtext.ts` and
  `packages/server/src/domains/documents/validator.ts` (4 import lines go with them), then add the duplicate-symbol
  and unreachable-export checks in §5.2/§5.4 so a third copy cannot be created.
- **OSS precedent:** the Django deprecation discipline — a superseded module is deleted in the same change that
  introduces its replacement, and the import graph (not a comment) is what makes deletion safe.
- **Effort / risk:** S / low; **Depends on:** none. **Do not:** copy the three table node types into the fork, or
  update the stale validator to `documentId`, to "sync" them — both are the second fork.

### `DOC-05` — Two locale-fallback rules in one package, and the read path picks a language by object key order
- **Symptom:** for a field localized in `fr` and `de` with tenant default `en-US`, the public read returns whichever
  was written first — two tenants with identical data render different languages, and re-saving one value can change
  which language is served.
- **Evidence:** [locale.ts:11-16](../../../packages/documents/src/locale.ts:11) ends `return Object.values(map)[0];` —
  insertion order. The forms path uses a different chain (exact locale, base language, fallback locale, then "any
  locale that has text", [forms.ts:79-84](../../../packages/documents/src/forms.ts:79)), and the storefront read path
  calls the first one
  ([content.service.ts:221-222](../../../packages/server/src/domains/documents/services/content.service.ts:221)). Count:
  **2** locale-resolution rules exported here; 1 is order-dependent, and it is the one on the read path.
- **Root cause:** RCD-5 — "which language do I show" is an `if` inside two functions instead of a resolved value, so
  no caller can be tested against another.
- **Impact now / at 10×:** silent wrong-language content that only reproduces with ≥2 non-default locales —
  single-locale demos (`locales: ["en-US"]`,
  [platform/index.ts:260](../../../packages/seeding/src/profiles/platform/index.ts:260)) never see it; `searchText`
  also flattens *all* locales ([content-search.ts:49-51](../../../packages/documents/src/content-search.ts:49)), so
  search matches languages the visitor never sees. At 10× multi-locale is the normal case with no deterministic answer.
- **Fix:** one `LocaleChain` value object — `resolve(locale, defaultLocale, enabled) → { value, usedLocale,
  fellBack }` with an explicit order (exact → base language → tenant default → **error**, never "first value");
  `pickLocalizedValue` and `resolveFieldLabel` become calls into it, and `fellBack` is what the admin UI shows.
  Invariant: *a fallback is a decision that can be reported, never an iteration order.* **OSS precedent:** Rails
  `I18n` fallbacks — a configured ordered chain behind an explicit flag; next-intl resolves and reports the locale used.
- **Effort / risk:** S / low; **Depends on:** none. **Do not:** sort the locale keys before taking `[0]` — that makes
  the wrong answer stable, not correct.

### `DOC-06` — A five-line shared helper is documented as used by the one consumer that re-implemented it
- **Symptom:** the package exports a public function whose doc comment names its consumer, that consumer does not
  import it, and the real consumer is never named.
- **Evidence:** [catalog-props.ts:5-14](../../../packages/documents/src/catalog-props.ts:5) says "Used by:
  packages/seeding profiles (specProps)", but
  [seeding commerce/index.ts:77-82](../../../packages/seeding/src/profiles/commerce/index.ts:77) declares an identical
  local `specProps`. The actual importer is `@noname/layout-defaults`
  ([specs.ts:2](../../../packages/layout-defaults/src/specs.ts:2)) with **55** call sites (`Select-String -Pattern
  'specProps\('`), while `packages/seeding/src/**` non-test files mention `@noname/documents` **0** times despite
  declaring the dependency. Neither copy has a test.
- **Root cause:** RCD-6 — the admission rule ("Not a junk drawer",
  [README.md:5](../../../packages/documents/README.md:5)) is prose, so a helper can live in the public surface with a
  wrong comment and a duplicate elsewhere.
- **Impact now / at 10×:** one duplicated 6-line generic, one wrong comment, one unused dependency edge — the only
  module added since the cleanup, and it already carries this document's two defects. At 10× every speculative helper
  here is a type two runtimes must never disagree about.
- **Fix:** keep the helper (55 call sites is real reuse), correct the comment, delete seeding's copy and import it,
  and add §5.3's gate. **OSS precedent:** Radix's `@radix-ui/react-primitive` is a one-function package whose docstring
  is derived from its usage — a comment cannot be the only record of who uses it.
- **Effort / risk:** S / low; **Depends on:** `SEED-05`. **Do not:** move it to `@noname/shared` — that package
  forbids generic helpers and its surface is deliberately 3 modules; this helper is CMS-shaped.

## 4. What is already right (protect it)

- **Zero runtime leakage.** All 35 import statements resolve to `zod`, `@noname/shared` or `./`, and the worker's
  `./richtext-html` entry is pure. No remediation here may add an import.
- **The delegation shims are shims, not forks** — `documents/shared/locale.ts:4-7`,
  `shared/content-search-meta.ts:1-12`, and the `@deprecated FieldDefinition` alias
  ([ports.ts:73-74](../../../packages/server/src/domains/documents/ports.ts:73)). This is the pattern `DOC-04`
  should have followed.
- **`parseRichTextFieldValue` / `isRichTextDocument` are the single gate** for rich-text shape — the API validator,
  both editors and the email renderer go through them. **Behavioural tests exist** (`forms.test.ts` 13.7 KB,
  `tiptap-bridge.test.ts`, `locale.test.ts`, `content-search.test.ts`); they are the only executable definition of the
  rules `DOC-01`/`DOC-03`/`DOC-05` propose changing, and must stay green.

## 5. Enforcement (make it stay fixed)

1. **`packages/documents/src/isomorphic.test.ts`** (new, colocated): read every `.ts` in `src/`, assert each import
   specifier is `./*`, `zod`, or `@noname/shared`. Fails on any `node:*`, `react`, `drizzle-orm`, `hono`,
   `@noname/server` import — the mechanical form of the package's reason to exist.
2. **`packages/server/src/domains/documents/no-second-definition.test.ts`**: parse the export list of
   `packages/documents/src/index.ts`, then assert no module under `packages/server/src` contains
   `export (interface|type|const|function) <name>` for those names. Fails if `DOC-02` or `DOC-04` return.
3. **`packages/documents/src/field-types.test.ts`**: assert `Object.keys(FIELD_TYPES).sort()` equals the `FieldType`
   members (via `satisfies Record<FieldType, FieldBehaviour>`) and that every type has a non-`"none"` editor or an
   explicit `unsupported: "<reason>"`. Fails on `DOC-03` and on any type added to one side only.
4. **CI: `pnpm exec knip --include exports --no-progress`** scoped to `packages/documents packages/server` with a
   checked-in allowlist. Catches the stale validator and the drift fork today (`DOC-04`).
5. **`DOC-01` acceptance test** in `packages/server/src/domains/documents/services/content-write.test.ts`: rename a
   field on a stub schema, assert a read still returns the old value under the old version. Red today; it is the
   criterion for the fix being done.

## 6. Not verified

- **Whether a field rename has happened in a deployed environment.** The mechanism is proven from code; no incident,
  issue or migration record was found. One-step check: `git log -S '"unknown field' -- packages/server` (0
  expected), plus `SELECT org_id, name FROM document_types` and compare each `schema.fields[].key` set with the key
  sets present in that type's `documents.data`.
- **Whether the client's `isEditableField` gap is intentional for `array`/`mediaList`.** No comment or test states
  it; `enum` is clearly not intentional because the seeded `notification_email.category` is an enum. One-step check:
  write §5.3 and ask the content-editor owner which assertions they reject.
- **The 10× cost of `resolve()`'s per-field asset round trips** (`content.service.ts:226-234` awaits per field). The
  N+1 shape is real; the query count was not measured and no runtime was exercised (filed as `SRV-CX-07` in
  `PKG-server-03`). Likewise **unproven: that `@noname/documents` resolves under a real `node` build** —
  `package.json` has no `main`/`types`, `exports` points at `./src/index.ts`, and every consumer here is
  `tsx`/bundler-resolved.
