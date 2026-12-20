# Live stack walk — 2026-12-20 (storefront, login, admin, MCP connections, live eval)

**Stack:** local API `:3300`, edge `:8787`, client `:5173` against Debian k3s shared infra via
`pnpm dev:stack` (stack ready in 63.2s; ClickHouse head 0004). API/edge `/health` 200; tenant-resolve
through client proxy `{"orgId":"404294781938761764","slug":"yogastore"}`.

## Browser (DSH sidebar browser)

- `/` storefront rendered: "Welcome to Noname", "Commerce extension demo layout", featured
  product "Blue Sneakers", cart/checkout; Sign in link present.
- `/login`: email/password fields; signed in as `admin@zitadel.localhost`.
- After login: `/` shows account links + "Sign out"; `/admin` renders admin shell (Dashboard,
  Content, Forms, Workflows, Layouts, Orders, Settings incl. Agents/Audiences, Observability,
  Account), dashboard cards/recent activity.
- This verifies login/admin shell; no workflow/agent UI walk was performed in this pass.

## External connection → MCP (same browser session, real HTTP)

1. `POST /api/external-connections` with the user session token, body
   `{"label":"live-walk","grants":["forms.render"]}` → **201**; connection id
   `8f82df78-7995-4891-b969-253256a24c2d`, status active, grant `forms.render`; one-time `nmec_`
   credential returned (not recorded here).
2. MCP `POST /api/mcp` with the connection credential, `tools/list` → **200**, exactly
   `[forms.render]` (filtered to the explicit grant ∩ exposed ∩ user-permitted).
3. `tools/call forms.submit` with that connection → **403** JSON-RPC `-32002 Forbidden`
   (non-granted tool rejected; no execution).
4. `DELETE /api/external-connections/<id>` with the user token → **200**, status revoked.
5. Same connection `tools/list` after revoke → **200** `{tools: []}` (default deny).

This closes the live MCP connection create/filter/deny/revoke walk. Raw response excerpts are from
the browser fetch results; no credential/token was committed.

## Live-model eval parity (merged main `3928e347`)

- Real provider via root `.env`, `--model=openai/openai/gpt-4o-mini` (wire `openai/gpt-4o-mini`),
  `--max-output-tokens=256 --max-steps=6`, suite `first-slice@1.2.0`:
  `agent-eval suite=first-slice@1.2.0 mode=live passed=2 failed=0 error=0`, run
  `d60bd2de-7d43-4b90-afa9-d58b47b1bbd6`, 10,695 ms; `site-builder.golden` PASS 7/7 (3 tools,
  tokens 4366, 6595 ms) and `localization.golden` PASS 7/7 (2 tools, tokens 3733, 4098 ms);
  cost unknown (`costMicros:null`). Fixture 13/13 remains the CI gate.
- Tracked L77 evidence under `docs/2026-12-19/L77-live/` includes run IDs, reports, pre-review
  and first-failure runs; an earlier live failure was due to the model inventing a content type /
  extra draft and is recorded honestly. Chain case is fixture-only (`applyDrafts` live chain
  unsupported by harness) and was not run live.

## Not covered by this walk

- Live workflow two-agent value slice end-to-end (parent park → approval → child resume → parent
  advance → trace spans) has not been driven through a running API/browser; the deterministic
  workflow/agent tests, D1 embedded/shared DB tests and real trace table are the current evidence.
- F1 SLO tuning/rerun (SLO-F1-4 fail, SLO-F1-1 unstable) remains; no scale claim.
- No live chain (`site_builder → localization` apply-then-translate) because live chains are
  rejected by the harness (`AGENT_EVAL_LIVE_CHAIN_UNSUPPORTED`).
