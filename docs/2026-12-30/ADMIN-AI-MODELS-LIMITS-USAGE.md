# Admin AI IA: Models, Limits and AI usage — decision record

**Date:** 2026-12-30
**Lane:** L166-admin-ai-ia
**Owner request:** implement the agreed admin IA; no live walk by the lane — the owner walks after merge.

## Problem

- The tenant AI console was called **AI & LLM**: an implementation name that named two products, repeated the
  sidebar group label and said nothing about what the page does. Its description exposed "Vault" and enumerated
  every tab.
- The console mixed model supply (`Providers`, `API keys`, `Models`) with cost-governance policy and reporting
  (`Usage`). Reporting is an observability job, not a configuration tab.
- The Agents workspace had a **Run limits** tab for the agent-runtime tool-call ceiling (default 24) while the AI
  console also had token/rate/concurrency limits. The two guards are genuinely different, but the shared
  "limit" vocabulary implied duplicate controls.
- Agents showed a tenant-wide **Running** badge and the "New runs are refused…" consequence sentence even with
  zero registered agents — a stop control with nothing to stop.
- `Create` defaulted to `site_builder` and described a landing page, although the composer and the catalogue
  support eight purposes.

## Chosen shape

- **AI → Models** at `/admin/settings/ai` (keeps the historical URL; route key `ai`, panel `admin_ai`).
  Tabs: **Providers | API keys | Catalogue**. Description drops Vault jargon; the secret statement lives on the
  API keys surface.
- **AI → Limits** at `/admin/settings/ai/limits` (route key `ai.limits`, panel `admin_ai_limits`), titled page
  with two tabs:
  - **Actions per run** — the existing `AgentPolicyForm` table moved from Agents (one tool-call ceiling per
    agent purpose, default 24).
  - **Tokens & spend** — the existing org/member/effective policy sections (per-run tokens, monthly tokens,
    requests/min, concurrency, allowlists, default model/key, alert thresholds).
- **Observability → AI usage** at `/admin/settings/ai-usage` (route key `ai.usage`, panel `admin_ai_usage`):
  the existing usage report as its own page.
- **Agents** tabs become **Agents | Access | Run history**; the old `agents.limits` route, `admin_agents_policy`
  panel and tab are deleted (no alias or compatibility path).
- **Agents stop control:** badge says **Runs allowed / Runs paused**; the impact sentence is shown only while
  paused, with a neutral open hint otherwise; the whole control renders only once the registry is loaded and
  non-empty. Empty registry, ownership and description copy are updated.
- **Create:** opening `/admin/agents/create` without `?agentType=` shows a purpose chooser over all eight catalogue
  entries (site builder first); choosing one opens the existing composer for that purpose. `loadAgentCreate` no
  longer silently defaults to `site_builder`. The Dashboard keeps its one "Build a landing page" shortcut.
- **Both limit guards stay enforced in their owning domains** (`actionsPerRun` in the agent executor;
  token/rate/concurrency/spend in the `llm` domain). This change only gives them one visible home, with their
  distinct units named.
- **AI route permission remains `integrations:manage`** for Models, Limits and AI usage: the console payload
  includes providers/credentials/models which the server opens only to that permission (only the admin tenant
  role holds it). In-page edit affordances remain separate: actions need auth management; token policy needs
  agent or auth management; without them the forms are read-only.

## Alternatives rejected

| Option | Why not |
|---|---|
| Keep "AI & LLM" / add more tabs | Name collision and jargon remain; Usage still mixes reporting into setup |
| Keep the Agents "Run limits" tab and add AI "Limits" | Two pages called limits with different units repeats the confusion |
| Put actions-per-run under Models | Wrong job: the runtime tool-call guard is not model supply |
| Drop actions-per-run, rely on tokens + timeout | A token budget does not stop many cheap tool calls; a timeout fires after the work is done |
| One merged Limits authority | Would collapse two domains/enforcement points and lose the single-authority boundary from the LLM RFC |
| Authority-filtered chooser | No per-purpose authority read exists; adding one would need N calls or a new backend payload. The composer still shows the server's authority line and blocks an unpermitted start immediately after selection |
| Keep `agents.limits` as a redirect | Compatibility path; pre-production policy is to delete the old path in place |

## Precedent

- **AI hub with resource tabs / reporting as a sibling:** LiteLLM (Models + Endpoints, Virtual Keys, Usage),
  OpenRouter (Keys/BYOK vs Activity), Langfuse (LLM Connections vs usage/cost), Open WebUI (Connections, Models).
  See [RESEARCH-OSS-AI-SETTINGS-PRECEDENT](../2026-12-25/RESEARCH-OSS-AI-SETTINGS-PRECEDENT.md).
- **Step/loop caps alongside token budgets:** OpenAI Agents SDK `max_turns`, CrewAI `max_iter`, Dify Agent
  Max Iterations, AutoGen `MaxMessageTermination` + `TokenUsageTermination`, Vercel AI SDK `stopWhen(stepCountIs)`;
  LiteLLM budgets (`max_budget`, `tpm_limit`, `rpm_limit`, `max_parallel_requests`).
- **Agent creation picks a purpose first:** Dify (choose app type → builder), Copilot Studio (what to build →
  canvas), LibreChat (pick agent → chat).
- **Stop controls separate from policy:** the 2026-12-29 work-first decision already moved the tenant stop out
  of policy tabs; this change only makes its state truthful.

## Deliberately left out

- No database schema or migration change.
- No change to enforcement points, limits values, funding rules, or authority resolution.
- No new permissions, no new backend reads (the chooser lists the static catalogue; it does not prefetch
  per-purpose authority), no new API endpoints.
- No merged org-wide action-approvals inbox and no website import (already deferred).
- No live browser walk by this lane (owner request); the merged head must be reset and walked by the owner.

## Verification

Lane scoped gates (see `docs/progress/L166.md` for commands/counts): typecheck, lint, format check, contract
check, affected client/admin and seeding/catalog/layout/auth tests under the repo's `--parallel` isolation.
Owner live-walk scenarios are listed in the lane progress file.
