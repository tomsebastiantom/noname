# Bun build runtime + complete fr-CA platform LLM pack (2026-12-28)

## Bun build

**Problem.** `bun run build` exited 1 even after L136 fixed the `@noname/cli` chromium-bidi resolution
(`--packages external`). The server, CLI, browser SDK and client build steps invoked `tsc`, Vite and Rspack via
their node shebangs, so they resolved whatever `node` was first on the host PATH. On this machine that is
**Node 18.16.0**: Vite 8/Rolldown needs `node:util.styleText` (Node 20.19+), and TypeScript 7's extensionless
`bin/tsc` fails under Node 18's ESM loader. `bun run verify` stayed green because its lint/format/test/typecheck
all run in Bun.

**Long-term fix (Bun docs).** Bun documents running Vite through the Bun runtime with
`bunx --bun vite build`; `bun run --bun`/`bunx --bun` makes node-shebang CLIs execute on Bun instead of Node. The
same rule now applies to all workspace node-shebang build CLIs:

| Package | Build / dev script now |
|---|---|
| `@noname/browser-sdk` | `bunx --bun vite build && bunx --bun tsc --emitDeclarationOnly` |
| `@noname/server` | `bunx --bun tsc -p tsconfig.build.json` |
| `@noname/cli` | `bun build … --packages external && bunx --bun tsc --emitDeclarationOnly` |
| `@noname/client` | `bunx --bun rspack build …` (and `bunx --bun rspack serve` for dev) |

`bun run build` no longer depends on the host's Node version; it needs Bun 1.5 only (Bun docs:
<https://bun.com/docs/guides/ecosystem/vite.md>, <https://bun.com/docs/pm/bunx>). Bun 1.5.0 still carries an
embedded Node compatibility runtime (`bunx --bun vite --version` reports `bun-v26.12.1`), which provides the
Node 20+ APIs Vite 8 and TypeScript 7 require.

**Guard.** `scripts/build-tooling.test.ts` fails if any workspace build script invokes `tsc`, `vite` or `rspack`
without `bunx --bun`, and pins the client dev Rspack launch. The guard fails on the old scripts (parent proof
below).

**Evidence.**

- `bun run build` → **exit 0** (browser-sdk, client, server, cli all `Exited with code 0`; client Rspack
  compiled with its two pre-existing warnings).
- `bun run verify` → **exit 0**: `No problems in 3078 files`, `All 3148 files are formatted`,
  **9249 pass / 0 fail** (`Ran 9408 tests across 1243 files`), workspace typecheck clean.
- `bun run check:surface` → **exit 0** (`surface ok (1847 files scanned)`).
- `bun --no-env-file test --timeout=15000 scripts/build-tooling.test.ts packages/seeding/src/profiles/platform/admin-language-pack-seed.test.ts`
  → 24 pass / 0 fail (3,825 expects).
- Parent proof: restoring the four old package.json build scripts while keeping the new guard fails
  `scripts/build-tooling.test.ts` (bare `vite`/`tsc`/`rspack` commands).

**Residual.** Build emit still uses TypeScript/Vite/Rspack (not `bun build` for the server/declarations), but
all are now launched through Bun runtime; removing those tools is a separate tooling migration.

## fr-CA platform LLM pack

**Problem.** The D-040 fr-CA pack closure covered the tenant `admin_ai` panel; the platform console
`admin_platform_llm` stayed partial (87/273 keys after L117, 186 missing). Missing keys fell back to English.

**Fix.** All 186 missing `admin_platform_llm.platformLlm` labels are translated in
`packages/seeding/src/profiles/platform/admin-language-packs/fr-CA.json` (273/273 keys), preserving every
`{placeholder}` (audited by the pack placeholder test). `platformLlmAdminLabels` is re-exported from
`@noname/layout-defaults` so the language-pack test can assert **exact parity** between the base label table and
the French pack: keys equal, no empty values, placeholder sets equal. This mirrors the D-040 `admin_ai` parity
test and replaces the named residual.

**Evidence.**

- Language pack test: 24 pass across the two files above (includes parity, placeholder, UTF-8/accents,
  unknown/structural key validation, seeding idempotency).
- Pack still validates against the seeded vocabulary; no registry spec change (the panel seed spreads the
  same label table).
- `bun run seed:admin-language` → `admin language pack fr-CA: updated`; a direct read of
  `admin_language_packs` for `fr-CA` returned `platformLlmKeys = 273` (seeded platform org, remote Postgres).

**Scope note.** This closes the named `admin_platform_llm` residual. Other pilot panels outside the completed
`admin_ai` and `admin_platform_llm` surfaces remain intentionally partial (missing-key fallback contract).
