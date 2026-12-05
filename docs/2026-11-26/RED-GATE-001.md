> **CLOSED AUDIT — deprecated 2026-12-04.** This document belongs to the code-quality audit programme, now closed.
> Do not pick work from it, do not reopen findings, and do not treat its status as current.
> Final state and rules: `docs/AUDITS-CLOSED.md` · current backlog: `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.

---

# RED-GATE-001 — `pnpm check` was red for 70 diagnostics; root cause and repair

**Status:** **Fixed (2026-11-26).** `pnpm check` is green: 1327 files checked, 0 diagnostics.
**Date:** 2026-11-26
**Kind:** repair + process. No product behavior change; three lint findings were real code smells and are
called out in §4.

---

## 1. Symptom

`pnpm check` (= `biome check`) reported **70 errors + 3 warnings** across 1326 files. The previous
`BUILD-STATUS.md` recorded this as a "known red gate, not fixed here". Two consequences:

- the one command that would have caught the drift could not be used as a gate, so "lint passes" meant
  nothing for recent commits;
- one file could not even be *read* by the tool (see §2.2), which surfaced as a Biome **internal error** —
  the kind of failure that hides further problems behind it.

## 2. Root cause

Not one bug: **an unenforced gate plus two Windows-tooling artifacts**. Evidence for each.

### 2.1 No enforcement point existed

- There is no `.github/workflows`, no `.gitlab-ci.yml`, no hook config in the repository (checked).
- `biome check` therefore only ran when someone remembered; recent feature commits (schedules,
  tenant-registry, platform-access, preview) were never formatted. That is why the diagnostics cluster on
  exactly the newest domains rather than spread evenly.

### 2.2 One file was not UTF-8

`packages/client/src/core/actions/forms.ts` contained **two `0x97` bytes** inside a comment — the
Windows-1252 encoding of `—` (em dash), which is invalid UTF-8. Biome reported
`internalError/io × stream did not contain valid UTF-8`.

Identification: every high byte in the file was those two, at offsets 3419 and 3445, and 0x97 is `—` in
CP1252. That is the signature of a file written by **Windows PowerShell 5.1 `Set-Content`/`Out-File`**,
whose default encoding is the ANSI code page, not UTF-8.

Fixed by re-decoding the file as CP1252 and writing it back as UTF-8 (no BOM). Only the comment changed.

### 2.3 Two `package.json` files were written by `ConvertTo-Json`

`packages/auth/package.json` and `packages/server/package.json` carried the unmistakable fingerprint of
PowerShell's `ConvertTo-Json`: 4-space indent, **two** spaces after the colon, and nested objects indented
by the accumulated depth rather than by nesting level. Same class of cause as §2.2 — a PowerShell writer
that does not follow the repository formatter.

Fixed by running the formatter. The parsed JSON of all three affected JSON files is byte-identical in
meaning (`JSON.parse` deep-compare before/after: identical), so this is formatting only.

## 3. Repair

1. `biome check --write` — 53 files reformatted / imports organised / safe fixes applied.
2. Manual fixes for the 8 diagnostics that were not safely auto-fixable (§4).
3. Re-encode `forms.ts` as UTF-8 (§2.2).
4. Re-run until **0 errors, 0 warnings**.

## 4. The manual fixes (and what each one actually was)

None were "silence the linter"; each had a cause worth naming.

| File | Diagnostic | What it really was | Fix |
|---|---|---|---|
| `packages/eval/src/vault-auth.ts` | unused param `path` | the login URL is built from `mount`; `path` was passed `"approle"`/`"kubernetes"` and never read — a leftover from when the URL used it | removed the parameter and both arguments |
| `packages/workers/src/auth.ts` | unused function | `acceptableAudiences()` duplicated the audience list that `matchedAudience()` inlined | `matchedAudience` now calls the helper; one list, not two |
| `packages/client/.../PlatformTenantsAdmin.tsx` | unused variable | `showRetired` was read by a filter and **never settable** — a "show retired" toggle that was never built into the UI | removed the dead flag; the filter is now explicit, with a comment saying how to relax it |
| same file | array index key | history rows have no id and two events may share a timestamp | documented composite key + targeted `biome-ignore` with the reason |
| `packages/server/.../agent/registry-service.ts` | implicit `any` let ×2 | `actor` / `exchanged` were assigned in `try` and used after `catch` | typed from the functions that produce them; `mapExchangeError` is `never`, so the flow is sound |
| `packages/server/.../platform-access/index.ts` | unused import | `CREDENTIAL_ACTIONS` imported for a re-export that already imports it from the source module | dropped the local import |
| `packages/server/.../tenant-registry/adapters/postgres.ts` | unused import | `TenantListFilter` no longer used by the adapter | dropped |
| `packages/server/.../tenant-registry/service.test.ts` | unused imports | `tenantDirectory` / `TenantStatus` left over from the rename to `tenant-registry` | dropped |
| `packages/fixtures/.../email-specs.ts` | `${...}` in a plain string | **not a bug**: `{ $template: "..." }` is json-render's interpolation expression, resolved by the renderer | targeted `biome-ignore` citing the library contract |

## 5. Prevention (root-cause fix for the process, not just the files)

- Added `pnpm verify` = `pnpm check && pnpm -r typecheck && pnpm test`, so the whole gate is one command
  (previously the check existed but was not part of any single "is this commit shippable" command).
- `BUILD-STATUS.md` §6 now records the gate as closed instead of red, with the rule that it stays closed.
- Writers that do not follow the formatter are the upstream cause of §2.2/§2.3: any tool that rewrites
  repository files must write **UTF-8 without BOM** and then be followed by `pnpm fix`.

## 6. Verification

| Check | Result |
|---|---|
| `pnpm check` | **0 diagnostics**, 1327 files |
| `pnpm -r typecheck` | clean, all packages |
| `pnpm test` | see the commit message / suite log: no failures |
| JSON semantics of the 3 reformatted JSON files | identical before/after (`JSON.parse` deep compare) |
| `import "./load-env"` still first in `server/src/index.ts` and `worker.ts` | yes — import organising did not move side-effect imports |
