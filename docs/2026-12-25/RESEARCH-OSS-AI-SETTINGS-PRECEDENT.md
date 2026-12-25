# OSS / primary-source precedent — AI settings IA and model selection

**Date:** 2026-12-25. **Method:** official docs, official repo source, and first-party product pages fetched in this session. No screenshots were inspected; the evidence below is text/source. **Load caveats:** Portkey's older docs host returned HTTP 526, so current `portkey.ai/docs` pages are cited; AnythingLLM's docs body did not load within the fetch budget, so it is excluded. Open WebUI's old settings path returned 404; the current path is cited.

## Executive summary

- **Recommended mapping:** take AI out of `Integrations`. Keep Email & delivery, In-app inbox, Webhooks, and External OAuth there. Put tenant AI under **Settings → AI**, with tabs **Overview**, **Providers**, **Models**, **Policies**, and **Usage**. This mirrors LiteLLM's separate AI pages, Portkey's Model Catalog, and Open WebUI's admin settings tabs rather than one mixed page.
- **Remove Agents from Integrations.** In the products inspected, agents are a product/work surface (Dify's Orchestrate, LibreChat's Agent Builder, Open WebUI's agent models in the picker, Portkey's separate Agent Catalog), not a provider-credential subsection.
- **Provider cards must name provenance and role.** Group **Platform providers** and **Organization providers**; on every card show credential source (`Platform key` / `Organization key` / `No key`), verification state, and model count. Exactly one provider should carry **Default route**, matching Vercel's `In Use` and OpenRouter's shared-capacity language.
- **Make provider setup one flow:** provider → credential (reuse an existing one or add a new one) → test → fetch/choose models → save. Do not keep provider, key, and manual model addition as three separate prerequisites; LiteLLM, Dify, Portkey, and Open WebUI all tie a credential directly to model availability in one setup context.
- **Fetch models explicitly after a credential is entered/validated.** A **Fetch models** action and `last synced` status should call the provider's model-list endpoint and populate the allowlist, with a manual-ID fallback when `/models` is missing or unsuitable. This is the Open WebUI/LibreChat pattern, with different timing (see the sequence finding under Patterns).
- **Replace unbounded checkbox lists with a model chooser:** search, provider filter, pagination (e.g. 50/page), row checkboxes, selected-count/chips, select-all-page, and bulk enable/disable. LiteLLM's current model table is server-paginated with search and filters; Open WebUI combines search/filter with bulk actions.
- **Treat Usage as a sibling surface**, not a section inside the provider accordion. LiteLLM Usage, OpenRouter Activity, and Langfuse observability all keep spend/usage separate from credentials.
- **Agents belong in primary navigation**, as a sibling of AI settings or inside an AI workspace group. If the page is pure tenant configuration, make it a top-level settings peer of AI, never buried under Integrations.

## LiteLLM (Gateway)

- **Navigation:** top-level Admin UI pages: **Models + Endpoints**, **Virtual Keys**, **Usage**, and **Logs**; the quickstart adds **Playground**; agents are **Agentic → Agents**. `All Models` and `LLM Credentials` are tabs inside Models + Endpoints, so provider credentials sit next to models without owning the whole page. ([gateway](https://docs.litellm.ai/docs/simple_proxy.md), [quickstart](https://docs.litellm.ai/docs/proxy/docker_quick_start), [Agent Gateway](https://docs.litellm.ai/docs/a2a.md), [model management](https://docs.litellm.ai/docs/proxy/model_management))
- **Flow:** Models + Endpoints → Add Model → pick provider and models → paste provider key → **Test Connect** → Add Model. A named reusable credential can instead be selected from **Existing Credentials**. ([quickstart](https://docs.litellm.ai/docs/proxy/docker_quick_start), [model management](https://docs.litellm.ai/docs/proxy/model_management))
- **Discovery is not live provider fetch:** the Add Model dropdown builds options with `getProviderModels(provider, modelMap)`, filtering an in-code model map; it does not call the provider's `/models` endpoint on that path. ([source](https://raw.githubusercontent.com/BerriAI/litellm/30f33a949b8a2bb890a2baee18e2ab7ab015a4f7/ui/litellm-dashboard/src/components/provider_info_helpers.tsx))
- **Long catalogs:** `All Models` documents a search box and provider filters. The current table is a shared DataTable with server-side search/filter/sort/pagination, page sizes 10/25/50, and a total like “Showing 1-50 of 137”; rows also expose a pause/resume switch. ([docs](https://docs.litellm.ai/docs/proxy/model_management), [table change](https://patch-diff.githubusercontent.com/raw/BerriAI/litellm/pull/34363.diff))
- **Two credential layers:** `LLM Credentials` are admin-owned provider credentials reusable across models; `Virtual Keys` are client-facing keys with their own budget and model access. ([model management](https://docs.litellm.ai/docs/proxy/model_management), [gateway](https://docs.litellm.ai/docs/simple_proxy.md))
- **Usage:** a top-level page; agent spend appears there under **Agent Usage (A2A)**. ([gateway](https://docs.litellm.ai/docs/simple_proxy.md), [Agent Gateway](https://docs.litellm.ai/docs/a2a.md))

## Open WebUI

- **Navigation:** two settings layers: Admin Settings (global) and User Settings (personal). Admin settings are tabs inside the Settings dialog including **Connections**, **Models**, and **System Model**; custom models are in **Workspace → Models**, admin base-model management in **Settings → Models**. ([settings](https://docs.openwebui.com/getting-started/quick-start/settings), [models](https://docs.openwebui.com/features/models))
- **Connection flow:** add an OpenAI-compatible connection with URL and API key; **Verify Connection** calls the provider's `/models`; after verification, **Model IDs** suggests discovered IDs. The allowlist is a chip input: type an ID and press Enter; on OpenRouter it recommends a filtered allowlist because the full list is thousands of models. Missing `/models` falls back to manual IDs. ([OpenAI-compatible](https://docs.openwebui.com/getting-started/quick-start/connect-a-provider/starting-with-openai-compatible))
- **Long catalogs:** admin Models has **Search Models**, a filter button (source, availability, status, visibility, access, default, tags), Shift-click row range selection, and bulk enable/disable/show/hide. **Actions** applies Enable All/Disable All/Show All/Hide All to the current view; the docs explicitly say this helps when a provider exposes hundreds of models. ([model settings](https://docs.openwebui.com/features/models/model-settings))
- **Picker UX:** the chat selector has a search box and tag filter; the model editor uses searchable pickers. ([models](https://docs.openwebui.com/features/models))
- **Agents:** agents appear in the **model picker** next to regular models, not in a separate settings section. ([agents](https://docs.openwebui.com/features/open-terminal/agents))

## Dify

- **Navigation:** **Integrations → Model Providers** is the model configuration destination; **Orchestrate → Agent** is the app-building destination; Dashboard/Logs sit under **Monitor**. Provider credentials and agent construction are separate layers. ([model providers](https://docs.dify.ai/en/cloud/use-dify/workspace/model-providers.md), [Agent](https://docs.dify.ai/en/cloud/use-dify/build/agent.md))
- **Platform vs BYOK:** Dify Cloud supplies AI credits; admins can add their own provider key, and Dify checks the key before enabling the provider. The two coexist: **Usage Priority** can be set to spend AI credits first, then the key. ([model providers](https://docs.dify.ai/en/cloud/use-dify/workspace/model-providers.md))
- **Model flow:** a provider's models are ready as soon as it is connected; **Add Model** is only for a missing custom/fine-tuned model. Multiple keys per provider are supported for separation and load balancing; **Default Models** sets task defaults. ([model providers](https://docs.dify.ai/en/cloud/use-dify/workspace/model-providers.md))
- **Agent surface:** an Agent app picks its model in the builder/preview; **Debug as Multiple Models** can run up to four models side by side. ([Agent](https://docs.dify.ai/en/cloud/use-dify/build/agent.md))

## LibreChat

- **Navigation / configuration:** custom endpoints are configured in `librechat.yaml` with secrets in `.env`; keys support environment references, `user_provided` (each user is prompted in the UI), or a direct value. `tenantId` can scope an endpoint, its credentials, and model specs to one tenant. ([custom endpoint](https://www.librechat.ai/docs/configuration/librechat_yaml/object_structure/custom_endpoint.md))
- **Model discovery:** `models.default` is required and is the fallback; `models.fetch: true` attempts to fetch the model list from the API (`/models`, or `/api/tags` for Ollama), defaults to false, defaults to a 5s timeout, and falls back to `default` on failure. ([custom endpoint](https://www.librechat.ai/docs/configuration/librechat_yaml/object_structure/custom_endpoint.md))
- **Catalog choices:** with `fetch: true`, LibreChat loads the full OpenRouter catalog; set `fetch: false` and list models to pin a fixed subset. ([OpenRouter](https://www.librechat.ai/docs/configuration/librechat_yaml/ai_endpoints/openrouter.md))
- **Agents:** **Agent Builder** is a robot icon in the sidebar rail. Its Model field chooses provider/model; agents are picked in the chat model picker under **My Agents**, with a search field. ([Agents user guide](https://www.librechat.ai/docs/user_guides/agents))

## Langfuse

- **Navigation:** **Organization Settings → LLM Connections** creates credentials inherited by every project; **Project Settings → LLM Connections** creates project credentials. Project overrides are labeled inherited/overridden. ([LLM Connections](https://langfuse.com/docs/administration/llm-connection))
- **Connection flow:** enter name and provider credentials; Langfuse checks the key. When **Enable default models** is on, provider default models appear in Playground/evaluator model selectors; custom models can be added to the connection. ([LLM Connections](https://langfuse.com/docs/administration/llm-connection))
- **Models vs execution credentials:** model definitions and prices are managed in **Project Settings → Models**, separate from LLM Connections. ([token & cost tracking](https://langfuse.com/docs/observability/features/token-and-cost-tracking))
- **Playground:** the LLM Playground sits under **Prompt & Skill Management**, uses the project's LLM connection, and is the prompt/model testing surface. ([Playground](https://langfuse.com/docs/prompt-management/features/playground))

## Portkey

- **Navigation:** **Model Catalog** is a top-level product with two sections, **AI Providers** (credentials/governance) and **Models** (gallery); **Virtual Keys** have been upgraded into Model Catalog. **Agent Catalog** is a separate registry surface. ([Model Catalog](https://portkey.ai/docs/product/model-catalog.md), [Agent Catalog](https://portkey.ai/docs/aigw/product/catalogs/agents.md))
- **Provider flow:** AI Providers → Add Provider; choose the AI service, then either select existing organization credentials from a dropdown or create new credentials; creating new credentials here auto-creates a workspace-linked Integration. ([Model Catalog](https://portkey.ai/docs/product/model-catalog.md))
- **Platform vs organization:** **Integrations** are organization-level credential vaults shared to workspaces; a workspace sees a shared Integration as an AI Provider. The Integrations dashboard has All, Connected, and Workspace-Created tabs. ([Integrations](https://portkey.ai/docs/product/model-catalog/integrations.md))
- **Model allowlist:** each Integration sets model provisioning, **Allow All Models** or **Allow Specific Models**; every Provider created from it sees only the enabled models. ([Integrations](https://portkey.ai/docs/product/model-catalog/integrations.md))
- **No fetched source** specifies the model-allowlist widget (checkbox vs chips) or its pagination; the documented control is the All-versus-specific allowlist mode. ([Integrations](https://portkey.ai/docs/product/model-catalog/integrations.md))

## Vercel AI Gateway

- **Navigation:** the AI Gateway dashboard has a **Model List**; AI Gateway API authentication and **BYOK** are separate pages, and BYOK credentials are configured at team level for all projects. ([models & providers](https://vercel.com/docs/ai-gateway/models-and-providers.md), [auth & BYOK](https://vercel.com/docs/ai-gateway/authentication-and-byok.md))
- **Model surface:** models are browsed in the AI Gateway **Model List**, on the public models page (filterable by provider), or via unauthenticated `GET /v1/models`; the gateway catalog, not a per-connection list, is the source. ([models & providers](https://vercel.com/docs/ai-gateway/models-and-providers.md))
- **BYOK flow:** provider list → **Add Key** → enter credentials → **Test API Key**; credentials are team-scoped, enabled by default, and dashboard marks a key **In Use**. Up to 10 keys per provider; the dashboard also has a searchable dropdown of gateway model slugs for mapping. ([BYOK](https://vercel.com/docs/ai-gateway/authentication-and-byok/byok.md))
- **Source labels:** requests normally use **Vercel's provider keys**; BYOK uses **your credentials**. If your credentials fail, the default is retry on Vercel's provider keys; **No Fallback to Vercel Keys** is an explicit setting. ([BYOK](https://vercel.com/docs/ai-gateway/authentication-and-byok/byok.md))

## OpenRouter

- **Navigation:** **Models**, **Chat**, **Rankings**, **Apps**, and **Pricing** are top-level destinations; API keys live at Settings → Management API Keys and workspace Keys, BYOK in workspace `/settings/integrations`, and aggregate usage in top-level **Activity**. ([learn](https://learn.openrouter.ai/courses/what-is-openrouter/what-is-openrouter), [management keys](https://openrouter.ai/docs/guides/overview/auth/management-api-keys.md), [BYOK](https://openrouter.ai/docs/guides/overview/auth/byok.md), [Activity](https://openrouter.ai/docs/guides/features/activity.md))
- **Catalog API:** `GET /api/v1/models` returns pricing, context, modalities, and params. An unfiltered call returns every text-output model (often several hundred KB); use `q`, modality/parameter filters, `sort`, and `limit`/`offset` (limit max 1000). ([models API](https://openrouter.ai/docs/api/api-reference/models/list-all-models-and-their-properties.md))
- **Catalog UI:** the models page filters by input modality, context length, pricing, supported parameters, and zero data retention. ([learn](https://learn.openrouter.ai/courses/what-is-openrouter/what-is-openrouter))
- **BYOK:** your own provider keys are encrypted; they are placed in **Prioritized** or **Fallback** sections and have a **This key applies to** Models filter; **Shared capacity fallback** controls whether failing/excluded models can fall back to OpenRouter's credits. OpenRouter charges 5% of list price when using BYOK. ([BYOK](https://openrouter.ai/docs/guides/overview/auth/byok.md))
- **Usage:** Activity slices by model, provider, API key, app, or user and shows usage type **credits vs BYOK**. ([Activity](https://openrouter.ai/docs/guides/features/activity.md))

## Ollama (secondary)

- **API-first model surface:** `GET /api/tags` lists models installed on the local server or available in Ollama Cloud; `GET /v1/models` is the OpenAI-compatible variant. There is no provider-key or organization-allowlist layer in these API schemas. ([tags](https://docs.ollama.com/api/tags.md), [OpenAI models](https://docs.ollama.com/api/openai-models.md))

## Patterns

| Pattern | What it means | Observed in | Source |
|---|---|---|---|
| AI hub with resource tabs | One AI destination, with Providers/Models/Usage as nav peers or tabs instead of one accordion page | LiteLLM, Open WebUI, Portkey, Langfuse | [LiteLLM](https://docs.litellm.ai/docs/proxy/model_management), [Open WebUI](https://docs.openwebui.com/getting-started/quick-start/settings), [Portkey](https://portkey.ai/docs/product/model-catalog.md) |
| Admin / user settings split | Instance policy is a ceiling; personal defaults and preferences are a separate layer | Open WebUI | [settings](https://docs.openwebui.com/getting-started/quick-start/settings) |
| Connection-first onboarding | Provider + credential + test happen in one setup context; models follow immediately | LiteLLM, Portkey, Open WebUI, Dify | [LiteLLM](https://docs.litellm.ai/docs/proxy/docker_quick_start), [Portkey](https://portkey.ai/docs/product/model-catalog.md), [Open WebUI](https://docs.openwebui.com/getting-started/quick-start/connect-a-provider/starting-with-openai-compatible), [Dify](https://docs.dify.ai/en/cloud/use-dify/workspace/model-providers.md) |
| Live discovery with fallback | `fetch`/`Verify` calls the provider model API; keep manual IDs for providers without a usable `/models` | Open WebUI, LibreChat | [Open WebUI](https://docs.openwebui.com/getting-started/quick-start/connect-a-provider/starting-with-openai-compatible), [LibreChat](https://www.librechat.ai/docs/configuration/librechat_yaml/object_structure/custom_endpoint.md) |
| Searchable paginated bulk-action table | Search + filters + server pagination + multi-select + bulk show/hide/disable | LiteLLM, Open WebUI, OpenRouter | [LiteLLM table](https://patch-diff.githubusercontent.com/raw/BerriAI/litellm/pull/34363.diff), [Open WebUI](https://docs.openwebui.com/features/models/model-settings), [OpenRouter](https://openrouter.ai/docs/api/api-reference/models/list-all-models-and-their-properties.md) |
| Source-labeled credentials | UI says whether a call/key uses platform credits or the customer's own account; fallback is explicit | Vercel, OpenRouter, Dify, Langfuse | [Vercel](https://vercel.com/docs/ai-gateway/authentication-and-byok/byok.md), [OpenRouter](https://openrouter.ai/docs/guides/overview/auth/byok.md), [Dify](https://docs.dify.ai/en/cloud/use-dify/workspace/model-providers.md), [Langfuse](https://langfuse.com/docs/administration/llm-connection) |
| Inherit / override tenancy | Org credentials are inherited; project/workspace can override and the UI labels which is in use | Langfuse, Portkey | [Langfuse](https://langfuse.com/docs/administration/llm-connection), [Portkey](https://portkey.ai/docs/product/model-catalog/integrations.md) |
| Agent as sibling surface | Agent builder/registry is separate from model/credential settings; agents are also selectable like models | Dify, LibreChat, Open WebUI, Portkey, LiteLLM | [Dify](https://docs.dify.ai/en/cloud/use-dify/build/agent.md), [LibreChat](https://www.librechat.ai/docs/user_guides/agents), [Open WebUI](https://docs.openwebui.com/features/open-terminal/agents), [Portkey](https://portkey.ai/docs/aigw/product/catalogs/agents.md), [LiteLLM](https://docs.litellm.ai/docs/a2a.md) |
| Usage as an analytics sibling | Usage/spend is its own view and slices by provider, model, key, or user | LiteLLM, OpenRouter, Langfuse | [LiteLLM](https://docs.litellm.ai/docs/simple_proxy.md), [OpenRouter](https://openrouter.ai/docs/guides/features/activity.md), [Langfuse](https://langfuse.com/docs/observability/features/token-and-cost-tracking) |

**Sequence finding:** the common sequence is connect/credential → validate/test → discover or choose models → allowlist → route, but discovery timing varies. Open WebUI's **Verify Connection** calls `/models` in the connection form before Save; LibreChat fetches at runtime when `models.fetch: true`; Dify makes a provider's models ready after its key check; LiteLLM's Add Model uses a built-in model map, not the provider's `/models`; and Vercel's BYOK adds credentials on top of the gateway catalog. ([Open WebUI](https://docs.openwebui.com/getting-started/quick-start/connect-a-provider/starting-with-openai-compatible), [LibreChat](https://www.librechat.ai/docs/configuration/librechat_yaml/object_structure/custom_endpoint.md), [Dify](https://docs.dify.ai/en/cloud/use-dify/workspace/model-providers.md), [LiteLLM](https://raw.githubusercontent.com/BerriAI/litellm/30f33a949b8a2bb890a2baee18e2ab7ab015a4f7/ui/litellm-dashboard/src/components/provider_info_helpers.tsx), [Vercel](https://vercel.com/docs/ai-gateway/authentication-and-byok/byok.md)) So "fetch after save" is not a universal step; tying discovery to credential validation, with manual fallback, is the recurring pattern.

**Selection control evidence:** Open WebUI uses chips with type-ahead for Model IDs and a shift-click table for bulk actions; Vercel documents a searchable dropdown for model mappings; LiteLLM and Open WebUI use searchable tables; Portkey documents an allowlist mode but not its widget. None of the fetched pages showed a dual-list transfer control or a plain unbounded checkbox list. **Virtualization:** no fetched source explicitly documents virtualized rendering; the evidence is search, filtering, and pagination instead.

## Recommendation for Noname

```text
Primary sidebar
  Agents                        ← builder/list, promoted out of Integrations

Settings
  AI
    Overview                    default route, effective policy, health, usage summary
    Providers                   [Platform providers] [Organization providers]
    Models                      catalog, allowlist, defaults, last-synced per credential
    Policies                    org policy, member policy, effective resolution
    Usage                       spend/tokens by provider, key, model, agent
  Integrations
    Email & delivery
    In-app inbox
    Webhooks
    External OAuth
```

**Provider card (one card per provider, not per key).**
- Group under `Platform providers` and `Organization providers`. On each card use explicit labels: `Platform key` or `Organization key`; `Tested <date>`; `No key`; `Sync failed`.
- Make one card the single **Default route**. Other cards can be `Available`, but never all simply `Active`; a provider with no usable key must not look equal to the default. Use Vercel's `In Use` and OpenRouter's `shared capacity` clarity.
- Show `Credential: Platform` or `Credential: Organization / <name>`, model count (`12 enabled / 460 fetched`), and a primary **Test connection** / **Fetch models** action.
- For platform providers, render the key as read-only `Managed by platform` (only for the providers that actually have a key). Distinguish "platform-managed" from "platform default"; only one can be default.

**Setup flow.**
1. **Add provider**: choose provider type, enter base URL.
2. **Credential**: choose an existing organization credential or add a new one; validate/test.
3. **Models**: auto-fetch after save with a visible **Fetch models** action and timestamp; accept a subset or `Allow all`; manual IDs remain available if the provider does not implement `/models`.
4. **Save**. Do not create provider, key, and model entries as unrelated steps.

**Model picker.**
- Use a searchable modal/table, not an inline checkbox wall: debounced search; provider filter; optional capability filter; 50/page pagination; row checkboxes; selected chips and `N selected`; `Select all on page`; `Clear`.
- Bulk actions: enable, disable, make default, remove. Keep selection when changing pages and show selected items even if off-page.
- Source for this shape: LiteLLM's server-paginated searchable table with page sizes and total counts; Open WebUI's search/filter plus shift-click bulk action bar, explicitly aimed at providers with hundreds of models. Add explicit `Select all matching` only if the backend can express it safely.
- Open **Fetch models** as a provider-scoped job; if 460 models arrive, the modal should land filtered or paginated, never append 460 rows to the page.

**Adopt 3 patterns.**
1. **AI hub with resource tabs** (LiteLLM, Portkey, Open WebUI): separate AI from integrations/email/webhooks; make Providers, Models, Policies, Usage directly addressable.
2. **Connection-first with live discovery and fallback** (Open WebUI, LibreChat, Dify): provider + credential + test + fetch in one flow; allowlist the result, keep manual fallback.
3. **Searchable paginated multi-select table** (LiteLLM, Open WebUI, OpenRouter): search/filters/server pagination/bulk actions, which is the opposite of a 460-row checkbox list.

**Reject 3 patterns.**
1. **The collapsible mega-page**: AI, Email, Inbox, Webhooks, and OAuth in one 2,100-line component destroys deep links and makes "where do I set the default model?" unanswerable; the inspected products treat provider credentials and unrelated integrations as separate surfaces.
2. **The unbounded checkbox inventory**: 460 fetched models as one checkbox list has no search, filtering, pagination, or clear selection state; OpenRouter itself says its unfiltered catalog is hundreds of KB and provides `q` + `limit`/`offset`.
3. **Ambiguous provider status**: showing every platform provider as `Platform / Active / Managed by the platform` with no credential-source or default-route distinction leaves it unclear which provider has a key and which is the default route. Use source, key state, and one default-route badge.

## Sources

- https://docs.litellm.ai/docs/simple_proxy.md
- https://docs.litellm.ai/docs/proxy/model_management
- https://docs.litellm.ai/docs/proxy/docker_quick_start
- https://docs.litellm.ai/docs/a2a.md
- https://raw.githubusercontent.com/BerriAI/litellm/30f33a949b8a2bb890a2baee18e2ab7ab015a4f7/ui/litellm-dashboard/src/components/provider_info_helpers.tsx
- https://patch-diff.githubusercontent.com/raw/BerriAI/litellm/pull/34363.diff
- https://docs.openwebui.com/getting-started/quick-start/settings
- https://docs.openwebui.com/getting-started/quick-start/connect-a-provider/starting-with-openai-compatible
- https://docs.openwebui.com/features/models/model-settings
- https://docs.openwebui.com/features/models
- https://docs.openwebui.com/features/open-terminal/agents
- https://docs.dify.ai/en/cloud/use-dify/workspace/model-providers.md
- https://docs.dify.ai/en/cloud/use-dify/build/agent.md
- https://www.librechat.ai/docs/configuration/librechat_yaml/object_structure/custom_endpoint.md
- https://www.librechat.ai/docs/configuration/librechat_yaml/ai_endpoints/openrouter.md
- https://www.librechat.ai/docs/user_guides/agents
- https://langfuse.com/docs/administration/llm-connection
- https://langfuse.com/docs/observability/features/token-and-cost-tracking
- https://langfuse.com/docs/prompt-management/features/playground
- https://portkey.ai/docs/product/model-catalog.md
- https://portkey.ai/docs/product/model-catalog/integrations.md
- https://portkey.ai/docs/aigw/product/catalogs/agents.md
- https://vercel.com/docs/ai-gateway/authentication-and-byok.md
- https://vercel.com/docs/ai-gateway/authentication-and-byok/byok.md
- https://vercel.com/docs/ai-gateway/models-and-providers.md
- https://openrouter.ai/docs/guides/overview/auth/byok.md
- https://openrouter.ai/docs/guides/features/activity.md
- https://openrouter.ai/docs/api/api-reference/models/list-all-models-and-their-properties.md
- https://learn.openrouter.ai/courses/what-is-openrouter/what-is-openrouter
- https://openrouter.ai/docs/guides/overview/auth/management-api-keys.md
- https://docs.ollama.com/api/tags.md
- https://docs.ollama.com/api/openai-models.md
