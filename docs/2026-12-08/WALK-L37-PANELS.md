# Walk — L37 agent panels (sidebar browser, 2026-12-09)

Stack on main (`d289fe21` + docs), logged in as `admin@zitadel.localhost` on `yogastore.localhost:5173`.

## L37-2 `/admin/settings/agents/policy` — PASS except clear-override

Observed, in order:

1. Page renders the effective table for all 8 catalogue types: e.g. `Analyst agent | analyst | Read-only | readAnalytics, readReportDataset, readOrders, readReplaySessions, readFeatureFlags, readDocument | 150,000 | 5,000,000 | 24 | 6 | Inherited | Running`.
2. **Edit policy** on `automation`, runs/min field set to **8**, **Save policy** → row becomes `… | 24 | 8 | Overridden | Running` and the DB has
   `tenant_settings.agentPolicies = {"automation":{"runsPerMinute":8}}`.
3. **Stop runs** on a registration → row `… Stopped … 398655937177124900 12/9/2026 10:09:57 AM`;
   `agent_kill_switches(scope=agent, agent_id=94ad301f-…, enabled=t, actor_id=398655937177124900)`.
4. **Clear stop** → the same rows become `enabled=f`.
5. **Clear override** → the edit form closes and the panel says “Override cleared; this agent type falls back to the
   org policy.”, but the row still reads `Overridden | 8` and the DB jsonb still contains
   `{"automation":{"runsPerMinute":8}}`. Reopening Edit shows `8` seeded. Reproduced twice.

**Defect DEF-L37-1**: the clear-override action was a no-op on the stored settings (the success copy was misleading).
Fixed by **L55** (json-render maps a null action param to undefined, so the removal never reached the PUT).

**Re-walk after L55 (2026-12-09):** Edit automation → Clear override → row falls back to **Inherited** (runs/min 6),
DB gentPolicies = {}, and a full page reload keeps **Inherited**. PASS.

## L37-1 `/admin/settings/agents/review` — not walked

The page needs a pending draft and/or a parked run with unapproved tools at walk time to exercise
approve/apply/tool-approval; none existed after the F4 walks (drafts were applied). To be walked after L55 with a seeded
draft (recipe in `L37.md`).
