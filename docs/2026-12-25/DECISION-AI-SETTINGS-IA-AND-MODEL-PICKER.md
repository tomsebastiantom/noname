# Decision — AI settings IA and the model chooser

**Date:** 2026-12-25 (America/New_York) · **Owner request:** the Integration page has too much (LLM and AI agents
belong in their own menu), model lists are unbounded walls rather than a fetched checkbox choice, and the
provider screen does not explain platform vs organization providers. Research:
[RESEARCH-OSS-AI-SETTINGS-PRECEDENT.md](RESEARCH-OSS-AI-SETTINGS-PRECEDENT.md) (LiteLLM, Open WebUI, Dify,
LibreChat, Langfuse, Portkey, Vercel AI Gateway, OpenRouter, Ollama; primary docs/source, 2026-12-25).

## Root cause

1. **One panel held five unrelated resources.** `adminIntegrationsSpec` mounted AI & LLM, email/comms, in-app
   inbox, webhooks and OAuth as collapsible sections of one page (`layout-defaults/src/specs.ts:250-414`). The
   first titled section also owned the page chrome, so `/admin/settings/integrations` rendered with the heading
   "AI & LLM" (`client/src/platform/admin-layout.ts:52-72`). "AI & LLM" was not a destination anyone could link
   to, and every unrelated integration paid for the AI console's length.
2. **The model controls assumed a short catalogue.** `ModelPicker` (`llm-admin-widgets.tsx:181-239`) rendered every
   model as a checkbox row in a scrolling box with no search or page; `ModelsSection` rendered every catalogue row
   as one table (`LlmSettingsAdmin.tsx:963-1126`). OpenRouter returns 460 models; the walk already recorded that
   long list as a UX follow-up.
3. **Provider status was not truthful per card.** Every platform provider rendered the same three pills
   (`Platform`, `Active`, `Managed by the platform`). The two seeded providers with no platform key looked exactly
   like the provider that actually carried the platform default route; the tenant had no way to tell which
   provider the platform actually funds.
4. **Discovery had no home before a key was saved.** Fetching models only worked through a *stored* credential
   (`models:refresh`), so adding a provider's own key could not show the provider's models and let the admin
   choose a subset first. The only selection control was the later key/policy allowlist.

## OSS precedent (what actually works elsewhere)

- **AI is a first-class resource area, not an Integrations subsection.** LiteLLM has top-level Models + Endpoints /
  Virtual Keys / Usage; Open WebUI has admin tabs for Connections, Models, System Model; Portkey has a Model Catalog
  with AI Providers and Models; Dify separates Model Providers from Agent orchestration. See
  [RESEARCH-OSS-AI-SETTINGS-PRECEDENT.md](RESEARCH-OSS-AI-SETTINGS-PRECEDENT.md) §"Navigation" and the pattern table.
- **Connection-first setup with live discovery.** Open WebUI's Verify Connection calls the provider's `/models`
  *in the connection form* before save; LibreChat fetches at runtime and keeps a manual fallback; Dify exposes a
  provider's models once its key is validated. The recurring sequence is provider → key → test/fetch → allowlist.
- **Long catalogues are searchable, paginated, multi-select tables.** LiteLLM's All Models is server-paginated with
  search/filter/sort (10/25/50 per page); Open WebUI adds search, filters, range selection and bulk enable/disable
  explicitly for providers with hundreds of models. No fetched source showed a plain unbounded checkbox wall.
- **Provider cards name provenance and role.** Vercel marks BYOK credentials "In Use" vs Vercel's keys; OpenRouter
  separates BYOK vs credits and shared capacity; Dify and Langfuse make platform credits vs own key explicit.
- **Agents are a peer product surface** (Dify Orchestrate, LibreChat Agent Builder, Portkey Agent Catalog), never a
  provider-credential subsection.

## Options

| Option | Cost / blast radius | Result |
|---|---|---|
| A. Keep one page, add search+pagination only | Small UI change | Still hides AI behind Integrations and keeps the misleading provider cards; rejected |
| B. Split AI into its own nav item, no picker/fetch changes | Medium seed+UI | Fixes "too much" but leaves 460-row walls and an impossible key→models step; rejected |
| C. **Split AI into its own surface; tab all five resources; searchable paginated picker; fetch-before-save with the existing catalogue rules** | Medium; new admin panel/route + one read-only preview route, no domain/schema change to LLM storage | **Chosen** — matches the OSS pattern and fixes all four root causes with one source of truth |
| D. Replace the admin surfaces with an external gateway UI | Large, duplicates the existing LLM domain | Rejected |

## Decision

**Information architecture.** Add a top-level **AI** sidebar section with two entries: **AI & LLM**
(`/admin/settings/ai`, new panel `admin_ai`) and **Agents** (`/admin/settings/agents`, moved from Settings). The
existing Integrations panel keeps only Email & delivery, In-app inbox, Webhooks and External OAuth. A generic
`AdminTabs`/`AdminTab` pair gives Integrations a titled tab strip (the title also fixes page chrome) and lazily
hides inactive groups without losing their state. The AI console uses five tabs — Providers, API keys, Models,
Policy (org + member + effective), Usage — so the page answers one question at a time and every resource is
addressable by URL through the new route/nav item. Agents remains its own page (with its existing deep-link
children). Platform LLM stays under Platform.

**Provider cards.** Split the provider list into **Platform providers** and **Organization providers**. Platform
cards say exactly one of "Platform default route", "Platform-funded models available" or "No platform-funded
models"; an active organization key adds "Your key attached". Organization cards show the endpoint and either
"Your key attached" or "No key yet — add one on API keys". This removes the ambiguity where the provider that
carries the platform default looked identical to a provider with no platform key.

**Model chooser.** Replace the unbounded `ModelPicker` with a searchable, paged multi-select (20 per page,
First/Previous/Page N of Y/Next/Last, selected count preserved across pages and search, stored refs not in the
catalogue stay selected). Use the same controls for the Models table (search + provider filter + 25 per page) and
the policy/member allowlists. No selection is silently dropped by paging or search.

**Fetch and choose before save.** Add one read-only org route
`POST /api/integrations/:orgId/llm/providers/:providerId/models:preview` with body `{apiKey}` → the provider's
model list. It never stores the key or the models and never substitutes an env/mock fallback. The Add API key form
shows a **Fetch models** button; the fetched models populate the same searchable checkbox picker used for the
allowlist. When the form fetched models, saving an organization-owned provider key refreshes its catalogue (the existing
`models:refresh` write path) and then applies the chosen allowlist/default model; a platform-owned provider's
catalogue remains platform-owned and only catalogue models can be enabled (the form says so). This mirrors Open
WebUI's Verify Connection + Model IDs and LibreChat's fetch-with-manual-fallback without inventing a second model
store. Manual model IDs remain available on the Models tab.

**Kept, not changed.** LLM persistence, policy resolution, credential ownership, Vault handling, cap enforcement
and the platform console's API remain untouched. The platform console shares the upgraded picker but not the
tenant preview route; its existing Test + Refresh models actions still fetch through a stored credential.

## Rejected alternatives

- Keeping the collapsible mega-page fixed only the list length; it did not make AI addressable or stop unrelated
  integrations from carrying the AI console.
- A dual-list transfer control or virtualized list were not supported by the fetched OSS evidence; search, filters
  and pagination are the documented patterns (OpenRouter's own `/models` API takes `q` and `limit`/`offset`).
- Storing a draft credential to preview models would make "Fetch" a persisted side effect and create a key on a
  failed/abandoned choice; the preview route keeps discovery read-only.

## Verification

- Parent-failing tests for: provider grouping/status labels; search/pagination/selection persistence in the
  picker; Models table search/provider filter/page; preview route success + platform baseUrl projection + typed
  bad body; auto-import + allowlist after an organization-provider key create; new admin route/nav and Agents move;
  Integrations title/tabs; fr-CA route/section coverage.
- Full `pnpm verify`, `pnpm -r build`, `pnpm check:surface`; fresh reset + seed; live walk at 1440/375 for the new
  nav, Integrations tabs, AI tabs, provider badges, model search/paging, fetch-and-select, and Agents page.
