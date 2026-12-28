# Platform provider setup — live walk and final gates

Date: 2026-12-27
Main at walk: `ab0fe856` (includes Bun 1.5 migration `ad3d2d6a`, L116/L119/L120 backend, L117 UI)
Stack: `bun run dev:stack` (API 3300, edge 8787, client 5173), remote k3s infra. Stack start required
`XDG_CONFIG_HOME=C:\Workspace\noname\.dsh\scratch\xdg` because the default wrangler registry file was EPERM;
both retries failed at the same stale registry path. With the alternate config home the stack started in 19.4 s.
Seeds: `bun run seed:admin-language` (fr-CA updated), `bun run seed:admin-registry` (admin_platform_llm revision 8
published).

## Gates

| Gate | Result |
|---|---|
| `bun run verify` | **exit 0** (contracts, lint, format, full Bund test run, typecheck) |
| `bun run check:surface` | **exit 0** — 1,847 files scanned |
| `bun run build` | **exit 1** — client and server builds exit 0; `@noname/cli` build cannot resolve `chromium-bidi/lib/cjs/...` from `playwright-core@1.64.1`; pre-existing Bun dependency gap, not introduced by provider setup |
| L116/L119 real-Postgres setup tests | exit 0 — provider setup commit/rollback, existing-provider credential setup, merge-rule disabled-fetched/manual cases (5 passed) |
| L117 scoped Bun tests | 14 files / 163 pass; seeding 3 files / 38 pass |
| L120 scoped Bun tests | 118 pass / 0 fail before the final audit-mode fix; final 3-file rerun 119 tests / 0 fail per lane evidence |

## Live walk — platform console (`operator@noname.localhost`)

1. Signed in at `http://noname-platform.localhost:5173/admin/platform/llm`; the platform manifest now loads
   (L114 fix). The old visible creation forms are gone:
   - no bottom **Add platform provider** form,
   - no bottom **Add platform API key** form,
   - no bottom **Add manual model** form.
   Provider cards expose **Add key**, **Add model**, **Edit**, **Retire**; top-level **Add platform provider** opens the
   guided flow.
2. **Add platform provider** wizard step 1: provider name/kind/base URL and **Next/Cancel** only; nothing is persisted
   by opening it.
3. Step 2: label, API key, **Test & fetch models**. With an intentionally invalid draft key and
   `https://api.openai.com/v1`, the preview failed and the UI showed **Continue with manual models (key not verified)**.
   The option is absent until a failure; it is explicit, not automatic.
4. Choosing manual fallback entered the manual-only Models step with **Add manual model**, **Next/Back/Cancel** and no
   other-provider picker. Cancel returned to the provider page without writing.
5. Provider card **Add key** opens the same wizard at the Key step (no provider step); **Cancel** exits without
   writing.
6. No temporary platform provider/key/model was saved in this live walk; the atomic commit and Vault/transaction
   rollback paths are covered by the real-Postgres and route/service tests above. Real platform providers (Anthropic,
   OpenAI) and their models were shown in the existing list.

## Residual notes

- `@noname/cli` production build failure due Bun-installed `playwright-core@1.64.1` requiring `chromium-bidi`.
  **Resolved 2026-12-28 in two parts:** L136 kept CLI dependencies external in the Bun build, and
  `docs/2026-12-28/BUN-BUILD-AND-FRCA-PLATFORM-PACK.md` moved the remaining node-shebang build CLIs
  (`tsc`, Vite, Rspack) onto the Bun runtime; `bun run build` is now exit 0.
- Stack start on the default wrangler config was blocked by its registry file; alternate `XDG_CONFIG_HOME` worked.
  Old backup registry file remains under `.wrangler/registry/noname-edge.bak-20261227`.
- **Resolved 2026-12-28:** the fr-CA `admin_platform_llm` pack is complete (273/273 keys) and parity-tested;
  see `docs/2026-12-28/BUN-BUILD-AND-FRCA-PLATFORM-PACK.md`.
