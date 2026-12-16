# Evaluation — localized editing and per-locale publishing UX

**Status:** **Evaluation only. Proposed scope extension for owner decision; no implementation approval and no product code changed.**
**Date:** 2026-12-16 (America/New_York).
**Baseline:** static review of `main @ 399116a4` (the last code change seen was the developer's clean commit; docs may be ahead).
**Related:** [Content entries UX review](./UX-REVIEW-CONTENT-ENTRIES.md), [Pagination RFC](./RFC-API-PAGINATION.md), [Implementation sequence](./IMPLEMENTATION-SEQUENCE.md).

## Short answer

**Yes — if a tenant can enable multiple locales, the new Content UX must treat locale as a first-class editing and publishing dimension.** “Publish” cannot remain one unexplained button with one status for the whole row.

The recommended interaction is:

- **One entry, one editor, locale switcher** — not a separate content entry or a completely separate editor page per locale.
- **Save draft never changes live content.** Draft and published state are separate.
- **Publish offers scope:** the current locale, a selected set of locales, or all enabled locales. Each locale shows whether it has changes, is published, has never been published, is disabled, or has validation errors.
- **Shared/non-localizable fields are clearly marked.** They are entry-wide, so their changes cannot silently apply to only one locale.
- **The public read returns only published locale data.** Incomplete drafts never leak through a fallback.

This is **not just a visual redesign**. The current model has one row-level status and no per-locale publication state. Delivering the choice honestly requires a new draft/published model and corresponding API/client changes. As with the other proposals, no backward-compatibility shim or backfill is needed: build the new model directly and reset/reseed development data if needed.

## What the current implementation actually does

| Finding | Evidence | Consequence for the UX |
|---|---|---|
| One entry holds every locale in field maps; it is not duplicated per locale. | `docs/2026-07-10/documents-domain.md:245-253`; `services/content-write.ts:41-51` merges a written locale into `data[field].locale`. | This is still the right logical identity. Shared fields and references belong to one entry. Keep the one-entry model. |
| The Content admin runs in one configured locale, currently `en-US`; no locale selector is rendered. | `ContentEntryAdmin.tsx:296` falls back to `CONTENT_DEFAULT_LOCALE`; the values load with that `locale`, and save sends it back. | The list says “Locale: en-US” but operators cannot choose another enabled locale or see per-locale readiness. |
| The persisted unit of publication is the whole row: `status` is `draft | published | archived`. | `documents` schema `schema.ts:116`; contracts `documents.ts:15`. | A single badge cannot truthfully say “French draft, English published”. |
| Editing an already-published row does not create a draft or un-publish it. `updateDocument` patches `data` and `updated_at`, not status. | `adapters/postgres.ts:593-620`; content update path `content.service.ts:254-314`. The admin action sets its local badge to `"draft"` after save (`use-content-entry-actions.ts:122-141`) but the stored row can remain `published`. | Save on a published entry can change live content immediately. There is no separate draft to review, so a per-locale save/publish selector alone would be misleading. |
| The historical localization walk observed this directly. | `docs/progress/walk-f.md:161-165`: after applying an fr-FR translation the data contains both locales, `status:"published"`; “the locale addition is live on apply with no separate publish”. | Confirms the risk in a real flow; it is not only inferred from an update helper. |
| Schema validation permits a locale map with only some locales; required checks accept any populated map. | `services/content-write.ts:33-67`; `validation/validator.ts:100-119`. | Publishing one selected locale needs its own completeness validation; “the entry has a title in English” does not prove French can be published. |

The current admin behavior should not be copied into the new design. In the new version, **Save draft** and **Publish** need separate persistent states; changing local React status after save is not a publication model.

## Recommended product model

### One logical entry, per-locale editing state

Keep one authored content entry with one identity and one set of shared/non-localizable fields. Localizable values stay keyed by locale. Do not create `product-fr` as a separate content entry; that duplicates shared fields and makes references/publishing harder.

Add explicit publication information per locale rather than deriving it from the row's single `status`. Conceptually each enabled locale has:

- **Never published / Not live** — no published values for this locale; public delivery uses the documented fallback.
- **Published** — live values are current; no unpublished locale changes.
- **Draft changes** — this locale has edits newer than its published values.
- **Unavailable to publish** — disabled in tenant settings, or invalid/incomplete for the chosen publication scope.

An entry-level summary can still exist for the master list, for example **Published · 1 locale has changes**, **Draft · never published**, or **Published in 2 of 3 locales**. It must derive from per-locale states, not replace them.

### Draft and published are separate data

The public storefront must read from a published projection only. A new implementation can use immutable published slices (e.g. a version of shared fields plus published localized values per locale) referenced by the entry; the working draft remains editable. Publishing selected locales activates only those new slices. Do not publish by flipping one status on the mutable draft row.

A clean design to evaluate in implementation: keep the shared/non-localizable values as one globally published slice and each locale's localizable values as independently publishable slices. On public read, compose the shared published slice + the requested published locale slice. This avoids duplicating shared fields per locale while allowing each language to publish independently. Existing `documentVersions` holds full snapshots; the implementation should choose either that or a new explicit published-locale representation with tests proving old live values cannot change before publish.

### Sharing rules for non-localizable fields

Some fields are shared by design (examples: `price`, `currency`, product id, image; `schema.ts` marks each field `isLocalizable`). They cannot meaningfully be published for one locale only.

Recommended rule: **localized changes publish for selected locales; a changed shared field publishes once for all locales currently using those shared values, and the dialog says so before confirmation.** If the product needs stricter all-or-nothing global edits, require all locales for a publish containing shared changes. The important requirements are:

- Never let a change to a shared field leak to live content before an explicit Publish action.
- Never imply that a selected-locales publish updates a shared price only for French while leaving English on old and new data by accident.
- Validation covers shared required fields plus the selected locale's required localizable fields.

### Required, missing and fallback values

For a selected locale, publishing requires its required localized fields to be present and valid. Missing optional fields can use the existing fallback chain, but the UI should say so (“Body falls back to English”) instead of showing a false complete translation. If the business wants to publish intentionally incomplete locales, offer an explicit **publish with fallback** state/warning rather than silently accepting gaps. A locale that is disabled in tenant settings is shown disabled and cannot be newly published; how its existing published slice is retained is a settings-policy decision, not a way to keep publishing it.

## Recommended editor and publish interaction

### Editing: one entry, locale tabs

- Put enabled locales in a clear tab/selector at the top of the entry editor: **English (US)**, **Français (FR)**, **Deutsch (DE)**. Show a small status indicator on each (Published, Draft changes, Not published, Needs attention).
- The URL preserves the active locale (for example a `locale=fr-FR` query parameter) so refresh, links and Back return to the same translation. This is not a separate content entry or a separate editor page.
- Show shared/non-localizable fields in a clearly labelled **Shared for all locales** section once, not duplicated in every locale tab. A localized field that is missing in French may show an English fallback hint but editing it must change only the active locale draft.
- Save draft has one clear outcome: the working draft is stored for this entry, and published content is untouched. The editor may still offer “Save draft” while viewing French; it does not publish French.
- Optional later helper: “Copy from English” or “Copy from another locale” as an explicit action with undo/review. Do not silently auto-fill on open.

### Publishing: explicit scope, not hidden bulk publication

When more than one locale is enabled and a localizable field exists, the primary action opens a small **Publish changes** dialog/sheet. For one enabled locale, a simple confirmation is sufficient. The dialog shows:

1. **Scope** — radio options **Current locale only** (French), **Selected locales** with checkboxes, and **All enabled locales**. Default to the current locale when it has changes; never make the broadest option the accidental default. If no locale has a draft change, disclose any shared-field changes and disable irrelevant localized choices.
2. **Locale rows** — each row has a friendly language name/code and state: “Will publish 3 changes”, “Already up to date”, “Not published yet — required fields missing”, “Draft changes remain after this publish” etc. Invalid/no-change rows cannot be selected for a pointless publish. Include a **Select all changed locales** convenience, distinct from blindly selecting invalid locales.
3. **Shared field notice** — if shared fields changed: “Shared changes (Price) will apply to all published locales.” The confirm button and post-publish message name that effect.
4. **Confirm** — button says the real consequence: **Publish French**, **Publish 2 locales**, or **Publish all locales**, with a pending state. No generic “OK”.
5. **Result** — toast/inline message names exactly what went live and what remains draft (`Published fr-FR. en-US changes are still draft.`) and updates the locale badges.

The master list should surface the derived summary rather than one misleading badge. Opening an entry retains its locale view or returns to the entry; the list filter should at least support locating entries with unpublished changes if that is part of the approved list scope.

### Suggested wire semantics (proposal, not final API names)

- `GET /entry` returns the working draft plus a per-locale publication summary/current published version references.
- Save/draft endpoints write only working-draft fields for the requested locale/shared scope; they never change live output.
- `POST /publish` accepts an explicit `locales` selection or an `all` intent and returns the new per-locale states. Server expands “all” and validates each selected locale; an invalid locale must not silently be dropped. Shared changes follow the chosen all/shared rule atomically.
- A publish request must check the revision/version the user reviewed so a concurrent draft edit is not published by mistake. Existing admin permission for publish still gates it.
- Storefront resolution reads only published values for the requested locale, with the explicitly documented fallback to a published default locale. Never read the mutable draft map because it happens to contain a locale key.

## Options considered

| Option | Benefits | Problems | Verdict |
|---|---|---|---|
| A. Keep one entry status; publish all enabled locales together | Simplest UI/backend; less granular state | Blocks publishing a ready French translation while German is unfinished; “selected locales” cannot work; requires strict all-locale validation. | Good only as a deliberately limited first product. Not the right fit if operators expect independent translations. |
| B. Per-locale draft/published state, one editor with locale tabs and explicit scope; shared-field rule (recommended) | Matches translation workflows; public reads safe; one entry identity; supports all/selected/current; auditable per locale | Real server/read-model work; more statuses and concurrency tests | **Recommended for the new Content design.** |
| C. Separate content entry/page per locale | Each locale can have independent lifecycle naturally | Duplicates shared fields, references and consistency; price/stock drift; site picks wrong entry; harder cross-locale overview | Reject. The existing one-entry-per-locale-maps design is right; add publication state instead. |
| D. UI-only locale selector/checkbox on current single status | Looks like a quick UX upgrade | Still cannot keep French draft without potentially live English changes; no per-locale validation/status; misleading publish button | Reject. It would be a false promise. |
| E. Only show all-locales Publish but allow drafts per field/locale UI | Slight UX improvement with no selection confusion | Does not deliver independent translation publishing or resolve shared-field / live-edit behavior; backend still needs draft/published separation to avoid live leaks | Insufficient if locale support is a requirement. |

**Recommendation: option B.** Keep one entry; separate working draft from published content; edit in locale tabs; publish current/selected/all with explicit per-locale readiness and shared-field consequences. This is a scope addition to the Content UX review and to the content backend/search work because the new public read and search projections must consume the published model, not today's mutable row. Implementation remains unapproved and this evaluation changes no code.
