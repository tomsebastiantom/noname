# Track T5 — Generative-UI and agent-UI standards: does a proprietary JSON UI survive?

Research date: 2026-11-20. Scope: A2UI, MCP-UI / MCP Apps, OpenAI Apps SDK → Plugins, Vercel AI SDK + json-render, AG-UI, Anthropic MCP Apps in Claude, CopilotKit, Thesys/OpenUI. Plus verification of ACP / UCP / AP2 as referenced in `docs/2026-08-22/AI-AGENTIC-COMMERCE-FUTURE.md`.

Verification pass 1 (2026-11-20): new file (no prior T5 existed); tools restored; 14 primary pages read; **31 claims verified against primary sources, 6 prior repo claims downgraded to unverified** (see §F7).

---

## 60-second summary

- **The wire format is gone as a differentiator.** In twelve months the "layout document → renderer" pattern was standardised twice, for free, by the two companies that own the surfaces: Google's **A2UI** (public 2025-12-15 at v0.8, **v1.0 stable 2026-11-11**, Apache 2.0, six platform renderers) and the MCP-backed **MCP Apps** extension (proposed 2025-11-21, authored jointly by OpenAI and Anthropic maintainers). A2UI is a JSONL stream of four message types over a client-owned component catalogue — structurally the same object our platform calls a layout document.
- **Code-as-UI lost; declarative-JSON won.** Both camps explicitly reject HTML/JS generation in favour of declarative component trees the host renders natively. That validates the architecture and simultaneously removes it as a pitch.
- **OpenAI de-proprietarised its own UI layer.** The Apps SDK is now documented as "Plugins", and the docs state ChatGPT "implements the open MCP Apps standard"; new UI must use the shared `ui/*` bridge, with `window.openai.*` demoted to compatibility aliases. The most commercially motivated vendor in the space abandoned its proprietary path.
- **What nobody standardises is the value.** Every camp is explicit that the **component catalogue is client-owned** (A2UI `catalogId`, MCP Apps pre-declared `ui://` templates, json-render zod catalogue). A2UI v1.0 went further and **deleted the `theme` property** — branding is entirely the renderer's job. No spec defines **who may see which component per user/tenant**, and no spec defines authorisation of component-triggered actions.
- **The generation step prices like a commodity.** Thesys has rebranded to **OpenUI Cloud** ("The Generative UI Company") and sells generative-UI calls at **$0.001–0.002 per call** ($49/mo for 25K calls). Vercel Labs ships **json-render** — 41 components, 6 actions, streaming, data binding, React Native, and **standalone React code export** — as free npm packages. CopilotKit's entry price is **$49/mo** and it deliberately meters *interactions*, not formats.
- **Version fragmentation is the only durable switching cost left.** A2UI 1.0 shipped 9 days ago, but Gemini Enterprise and ByteDance's Lynx still **support 0.9.1 only** and Jetpack Compose is 0.9.1 with 1.0 "coming soon". A normalisation/translation layer has real value for roughly the next 12–18 months — and then it doesn't.
- **Commerce standards take UI *away* from the merchant.** ACP's own docs say "**Agents render the checkout UI**" — layout is explicitly the AI platform's, not the seller's. UCP contemplates "embed business checkout" UI, and AP2 is mandates-and-credentials only. So the agent-surface commerce case is the one place our proposition genuinely weakens.
- **Verdict:** a proprietary *JSON UI format* does not survive. A proprietary **catalogue + permission-aware projection + verification + multi-tenant delivery** does, and is the only layer all four standards deliberately leave empty.

---

## Findings

### F1. What each spec actually is (the line that matters is envelope vs catalogue)

| claim | source URL | source date | confidence |
|---|---|---|---|
| A2UI is a JSON-based, streaming UI protocol: an agent sends JSON messages, a renderer builds the UI incrementally. Transport-agnostic; AG-UI is the "standard transport binding", with A2A and MCP bindings also defined. | https://a2ui.org/specification/v1.0-a2ui/ | created 2025-11-20, updated 2026-06-08 | high |
| A2UI defines exactly four agent→renderer messages: `createSurface`, `updateComponents`, `updateDataModel`, `deleteSurface`; v1.0 adds `callRendererFunction` / `agentFunctionResponse`. | https://a2ui.org/specification/v1.0-a2ui/ | 2026-06-08 | high |
| Components are a **flat list** with an adjacency list of ID references; the component with `id: "root"` mounts as child of the canonical `Surface`. Progressive rendering expected (placeholders for missing refs). | https://a2ui.org/specification/v1.0-a2ui/ | 2026-06-08 | high |
| Data binding is `{"@path": "..."}` (RFC 6901 JSON Pointer) or `{"@call": "...", "args": {...}}`; `updateDataModel` patches at a JSON Pointer so content changes without resending structure. | https://a2ui.org/specification/v1.0-a2ui/ | 2026-06-08 | high |
| The envelope schema is **catalogue-agnostic** by design: it `$ref`s a placeholder `catalog.json`, which you map either to the Basic Catalog or to your own company catalogue. Catalogues must use `ComponentId` / `ChildList` types so validators can verify tree integrity. | https://a2ui.org/specification/v1.0-a2ui/ | 2026-06-08 | high |
| A2UI is **declarative data, not executable code**: the client keeps "a catalogue of trusted, pre-approved UI components" and the agent "can only request to render components from that catalog" — framed as UI-injection defence vs iframes/HTML. | https://developers.googleblog.com/introducing-a2ui-an-open-project-for-agent-driven-interfaces/ | 2025-12-15 | high |
| MCP Apps is a proposed MCP **extension** (SEP-1865) standardising "the ability for MCP servers to deliver interactive user interfaces to hosts"; it consolidates MCP-UI and the OpenAI Apps SDK. | https://blog.modelcontextprotocol.io/posts/2025-11-21-mcp-apps/ | 2025-11-21 | high |
| MCP Apps wire format: UI templates are resources with a `ui://` URI, referenced from tool metadata (`_meta.ui.resourceUri`); **only `text/html`** is supported initially, rendered in a sandboxed iframe; app↔host comms use MCP JSON-RPC over `postMessage`. | https://blog.modelcontextprotocol.io/posts/2025-11-21-mcp-apps/ | 2025-11-21 | high |
| MCP Apps' MIME type is `text/html;profile=mcp-app`; `UIResource` is `{type:'resource', resource:{uri, mimeType, text|blob}}`. | https://mcpui.dev/guide/introduction | undated; accessed 2026-11-20 | high |
| MCP-UI ("`@mcp-ui/*`") now positions itself as an *implementation of* the MCP Apps standard rather than a competing spec: "Before MCP Apps existed as a standard, this project demonstrated…". | https://mcpui.dev/guide/introduction | accessed 2026-11-20 | high |
| AG-UI is explicitly **not** a generative-UI spec: it is the bi-directional runtime/event protocol between agent and app, and it "natively supports all of the above generative UI specs" plus custom ones. | https://docs.ag-ui.com/concepts/generative-ui-specs | accessed 2026-11-20 | high |
| AG-UI 1.0 is current with TS / Python / .NET SDKs; born from CopilotKit's partnership with LangChain and CrewAI; spec uses HTTP+SSE (and HTTP+Protobuf) transports. | https://docs.ag-ui.com/introduction | page modified 2026-11-12 | high |
| OpenAI's Apps SDK is now surfaced as **"Plugins"** for ChatGPT and Codex, and the UI guidance says ChatGPT "implements the open MCP Apps standard"; the recommended path for new UI is `_meta.ui.resourceUri` + the `ui/*` bridge. | https://developers.openai.com/plugins/build/chatgpt-ui | accessed 2026-11-20 | high |
| OpenAI publishes an explicit **deprecation-in-place mapping** from its proprietary aliases to MCP Apps: `_meta["openai/outputTemplate"]` → `_meta.ui.resourceUri`; `window.openai.toolOutput` → `ui/notifications/tool-result`; `window.openai.callTool` → `tools/call`. "New UI should use the shared fields." | https://developers.openai.com/plugins/build/chatgpt-ui | accessed 2026-11-20 | high |
| OpenAI still keeps proprietary value above the standard: `@openai/apps-sdk-ui` component library, `window.openai.requestCheckout`, `uploadFile`/`selectFiles`, `requestModal`, `widgetState` — "use `window.openai` only for capabilities that the shared specification does not cover". | https://developers.openai.com/plugins/build/chatgpt-ui | accessed 2026-11-20 | high |
| Vercel AI SDK "generative UI" is **not a wire format**: it is the convention of mapping a tool call's typed result to a React component in your own client (`part.type === 'tool-displayWeather'` → `<Weather {...part.output} />`). No catalogue handshake, no cross-host portability. | https://ai-sdk.dev/docs/ai-sdk-ui/generative-user-interfaces | accessed 2026-11-20 | high |
| Vercel Labs' **json-render** is the closest architectural twin to our layout-document model: `AI → json-render → UI`, a zod-defined catalogue (`defineCatalog`) constraining components/actions, JSON trees of `{root, elements{type, props, children}}`, `$state`/`$item`/`$index`/`$bindState` data binding, streaming progressive render, React **and React Native**, and **"Export as Code"** to standalone React with no runtime deps. | https://json-render.dev/ | accessed 2026-11-20 | high |
| json-render ships **41 components and 6 actions** out of the box (Accordion…Table, plus `on.press`/`on.change`/`on.select` handlers) and is published as `@json-render/core` + `@json-render/react`. | https://json-render.dev/ | accessed 2026-11-20 | high |
| AG-UI's own landscape table attributes A2UI → Google, **Open-JSON-UI → OpenAI** ("an open standardization of OpenAI's internal declarative Generative UI schema"), MCP-UI → "Microsoft + Shopify". | https://docs.ag-ui.com/concepts/generative-ui-specs | accessed 2026-11-20 | med — third-party attribution; Open-JSON-UI not independently verifiable (see Unverified) |

### F2. Maturity and adoption — real logos, but version lag everywhere

| claim | source URL | source date | confidence |
|---|---|---|---|
| A2UI went public 2025-12-15 at **v0.8**, Apache 2.0, with early client libraries for Flutter, Web Components and Angular; designed with Opal, Gemini Enterprise, Flutter GenUI and Google-internal teams. | https://developers.googleblog.com/introducing-a2ui-an-open-project-for-agent-driven-interfaces/ | 2025-12-15 | high |
| **A2UI 1.0 shipped 2026-11-11** — "the first stable version". Renderers: React, Angular, Lit (web), Flutter (mobile/web/desktop), SwiftUI (iOS), Jetpack Compose (Android, **still v0.9.1**, "1.0 coming soon"). Agent SDKs: Python, TypeScript, Dart. | https://developers.googleblog.com/a2ui-10-build-delightful-fast-reliable-agentic-experiences/ | 2026-11-11 | high |
| Named production/committed builders: **Atlassian** (Jira agent follow-up cards inside work items), **Alation** (AIOS feeds rendered in both Claude and Alation), **Bloomberg**, **ByteDance** (Lynx renderer released June 2026, **supports 0.9 today**, "adapting to 1.0"). | https://developers.googleblog.com/a2ui-10-build-delightful-fast-reliable-agentic-experiences/ | 2026-11-11 | high |
| **Gemini Enterprise** renders registered agents' A2UI responses using "the components in its A2UI component gallery" and "**supports A2UI 0.9.1 today**"; Google is "working on upgrading Gemini Enterprise to A2UI 1.0". Gemini Notebook ships A2UI cards. | https://developers.googleblog.com/a2ui-10-build-delightful-fast-reliable-agentic-experiences/ | 2026-11-11 | high |
| A2UI web + Flutter renderers "also work inside **MCP Apps**", so A2UI screens can appear in Claude and Gemini — i.e. A2UI is positioned as content *inside* the MCP Apps container, not a rival to it. | https://developers.googleblog.com/a2ui-10-build-delightful-fast-reliable-agentic-experiences/ | 2026-11-11 | high |
| MCP-UI SDKs were "adopted at leading companies and projects such as **Postman, Shopify, Hugging Face, Goose, and ElevenLabs**". | https://blog.modelcontextprotocol.io/posts/2025-11-21-mcp-apps/ | 2025-11-21 | high |
| MCP Apps client support: **Claude, Claude Desktop, VS Code GitHub Copilot, Microsoft 365 Copilot, Goose, Postman, MCPJam, Archestra.AI** — "host support varies by client". | https://modelcontextprotocol.io/extensions/apps/overview | accessed 2026-11-20 | high |
| Anthropic shipped interactive connectors on **2026-01-26** — Asana, Slack, Figma, Canva, Box, Hex, Amplitude, Clay, monday.com, with Salesforce "coming soon" — available on "**Free, Pro, Max, Ultra, Team, and Enterprise** plans" and in Claude Cowork. | https://claude.com/resources/articles/interactive-tools-in-claude | 2026-01-26 | high |
| MCP Apps is an **optional** extension: existing implementations keep working, and servers "should provide text-only fallback for all UI-enabled tools". | https://blog.modelcontextprotocol.io/posts/2025-11-21-mcp-apps/ | 2025-11-21 | high |
| *(conflict)* AG-UI attributes MCP-UI to "Microsoft + Shopify", whereas the MCP project credits community creators Ido Salomon and Liad Yosef with a community-maintained project. Treat maintainership as **contested/unclear**, not as a Microsoft-owned standard. | https://docs.ag-ui.com/concepts/generative-ui-specs ; https://blog.modelcontextprotocol.io/posts/2025-11-21-mcp-apps/ | 2026-11-20 / 2025-11-21 | low |

### F3. Pricing — what the market charges for the JSON generation layer

| claim | source URL | source date | confidence |
|---|---|---|---|
| Thesys now trades as **OpenUI Cloud**, tagline "**The Generative UI Company**". Tiers: Free ($0, 3K API calls/mo, bring-your-own LLM key); **Build $49/mo** (25K calls, then $0.002/call); **Grow $499/mo** (500K calls, then $0.001/call); **Scale** custom (self-hosting/VPC, SLAs). LLM tokens billed separately at provider rates, no markup. | https://www.thesys.dev/pricing | accessed 2026-11-20 | high |
| Thesys sells a second metered product: **Reports/Artifacts API** for generating slides and reports at **$0.01 per page operation** after 100 free pages/month, and explicitly consumes no LLM tokens. | https://www.thesys.dev/pricing | accessed 2026-11-20 | high |
| CopilotKit pricing is metered on **"interactions"** (one successfully completed agent request, inclusive of model/tool/sub-agent calls): Free self-hosted Developer Edition (30-day renewable licence), **$49/mo** pay-as-you-go with **10,000 interactions**/month org-wide then graduated rates, annual custom, buyable via **AWS Marketplace** private offer; dev/staging/test usage free. | https://www.copilotkit.ai/pricing | accessed 2026-11-20 | high |
| CopilotKit's monetised surface is the **runtime**, not the format: CopilotKit Intelligence (hosted/self-hosted), Channels (Slack/Teams), Product Analytics, Automatic Learning, OpenBot. A2UI/AG-UI/MCP Apps appear as free "Generative UI" docs sections. | https://www.copilotkit.ai/pricing | accessed 2026-11-20 | high |

### F4. Commerce protocols — ownership, scope, and whether layout is in scope

| claim | source URL | source date | confidence |
|---|---|---|---|
| **ACP** (Agentic Commerce Protocol) is "developed by" **OpenAI and Stripe**, "open source and community-designed under the **Apache 2.0** license"; any business or AI platform may implement it; "OpenAI is the first AI platform to implement ACP with ChatGPT"; "Stripe is the first compatible PSP with its Shared Payment Token". | https://www.agenticcommerce.dev/ | accessed 2026-11-20 | high |
| ACP standardises **checkout, payments and webhooks** endpoints (its reference sections), plus capability negotiation, extensions, lifecycle and security concepts; "REST and MCP compatible". It is headless: no component model, no layout schema. | https://www.agenticcommerce.dev/docs | accessed 2026-11-20 | high |
| **ACP puts UI on the agent side, explicitly**: "Agents render the checkout UI, collect buyer selections and payment credentials… while sellers keep their existing back-end models and payment processing." | https://www.agenticcommerce.dev/docs | accessed 2026-11-20 | high |
| **UCP** (Universal Commerce Protocol) is "co-developed by industry leaders" with a very long list spanning Google, Shopify, Etsy, Wayfair, Target, Walmart, Amazon, Microsoft, Meta, Salesforce, Stripe (shopping); Booking.com, Expedia, Amadeus, Hilton, Marriott, Trip.com (lodging); DoorDash, Uber Eats, Square, Toast (food). | https://ucp.dev/ | accessed 2026-11-20 | high |
| UCP capabilities are **Catalog, Cart, Checkout, Identity Linking (OAuth 2.0), Order** (+ Booking), over REST and JSON-RPC, with AP2, A2A and MCP "support built-in"; positioned as "surface-agnostic… chat, visual commerce, and voice". | https://ucp.dev/ | accessed 2026-11-20 | high |
| UCP does contemplate merchant UI in agent surfaces: "**Embed business checkout** — Embed and render business checkout UI… with advanced capabilities like bidirectional communication, and payment and shipping address delegation", alongside "power native checkout" against a seller's checkout API. So UCP allows, but does not define, a component/layout language. | https://ucp.dev/ | accessed 2026-11-20 | high |
| **AP2** is an open protocol, "available as an extension for the open-source Agent2Agent (A2A) protocol and Universal Commerce Protocol"; copyright Google, Apache 2.0, repo `google-agentic-commerce/AP2`. | https://ap2-protocol.org/ | copyright 2025 | high |
| AP2 standardises **verifiable digital credentials**: an *Open* and *Closed* **Checkout Mandate** (items + purchase details) and **Payment Mandate** (authorisation against an instrument), chained as a non-repudiable audit trail for human-present and human-not-present flows. No UI, no layout, no presentation layer. | https://ap2-protocol.org/ | copyright 2025 | high |
| AP2 v0.2 exists and was **donated to the FIDO Alliance**; standardisation continues in FIDO's Agentic Authentication and Payments Technical Working Groups. | https://ap2-protocol.org/ | accessed 2026-11-20 | high (donation) / — (date not stated) |
| ChatGPT commerce now routes "turn a decision into an action" through three options: submit a **merchant product feed** (discovery), "help ensure ChatGPT's **browser** can reach your existing website", or "build a **plugin** to connect supported purchases and bookings". A "Product checkout spec" and "Checkout API reference" still exist under Plugins. | https://developers.openai.com/commerce | accessed 2026-11-20 | high |

### F5. The synthesis: envelope commoditised, catalogue and policy not

| claim | source URL | source date | confidence |
|---|---|---|---|
| Every standard delegates the component set to the **client/host**: A2UI via `catalogId` ("a string identifier, not a resolvable URI"), MCP Apps via host-reviewed pre-declared `ui://` templates, json-render via an app-defined zod catalogue. | https://a2ui.org/specification/v1.0-a2ui/ ; https://blog.modelcontextprotocol.io/posts/2025-11-21-mcp-apps/ ; https://json-render.dev/ | 2026-06-08 / 2025-11-21 / 2026-11-20 | high |
| A2UI v1.0 **removed theming from the protocol**: "Removes rigid theme properties (removing hardcoded brand colors) to defer visual styling entirely to the target framework's native theme. A v1.0 `createSurface` that carries `theme` is invalid." Brand fidelity is 100% the renderer's problem. | https://a2ui.org/specification/v1.0-a2ui/ | 2026-06-08 | high |
| MCP Apps' security posture pushes visual consistency out of the standard too: initial HTML-in-iframe rendering is acknowledged as able to be "visually disjointed (it rarely matches your app's native styling)". A2UI's counter-pitch is exactly "native-first" rendering. | https://developers.googleblog.com/introducing-a2ui-an-open-project-for-agent-driven-interfaces/ | 2025-12-15 | high |
| **No spec in this survey defines per-user/per-tenant component authorisation.** A2UI has `@checks` (validation rules such as `required`, `email`) and `@accessibility`, not access control; MCP Apps defers to host consent ("hosts can require explicit approval for UI-initiated tool calls"). | https://a2ui.org/specification/v1.0-a2ui/ ; https://blog.modelcontextprotocol.io/posts/2025-11-21-mcp-apps/ | 2026-06-08 / 2025-11-21 | high |
| **No spec defines cross-tenant/multi-tenant delivery**: A2UI surfaces are per-renderer-lifetime `surfaceId`s; `catalogId` is a naming convention for collision avoidance, not a tenancy boundary. | https://a2ui.org/specification/v1.0-a2ui/ | 2026-06-08 | high |
| Verification is standardised only *structurally*: A2UI defines validator-compliance rules so automated validators can check parent→child references, and v1.0 verifies function calls "against runtime catalog definitions". Semantic/business-level verification is out of scope everywhere. | https://a2ui.org/specification/v1.0-a2ui/ | 2026-06-08 | high |
| The "decoupled data tool / render tool" split is now the recommended architecture in MCP Apps and is echoed in OpenAI's guidance — the model fetches data, then separately decides to render, so UI is chosen by the model after data, not alongside it. | https://developers.openai.com/plugins/build/chatgpt-ui | accessed 2026-11-20 | high |

### F6. What each camp will not do (the gaps we can sell into)

| camp | deliberate non-goal | source | confidence |
|---|---|---|---|
| A2UI | styling/theming (removed in v1.0), authorisation, tenancy, business-level validation | https://a2ui.org/specification/v1.0-a2ui/ | high |
| MCP Apps | visual fidelity to host design system (iframe), non-HTML content types, native widgets ("explicitly deferred") | https://blog.modelcontextprotocol.io/posts/2025-11-21-mcp-apps/ | high |
| AG-UI | any rendering or layout semantics ("describes an event stream rather than a rendering target") | https://docs.ag-ui.com/introduction | high |
| json-render / AI SDK | governance, policy, audit; catalogue is developer-supplied code | https://json-render.dev/ ; https://ai-sdk.dev/docs/ai-sdk-ui/generative-user-interfaces | high |
| ACP | UI entirely ("agents render the checkout UI") | https://www.agenticcommerce.dev/docs | high |
| AP2 | UI entirely (mandates and credentials only) | https://ap2-protocol.org/ | high |

### F7. Verification of claims already in our own docs (`docs/2026-08-22/AI-AGENTIC-COMMERCE-FUTURE.md`)

| prior claim | status after this pass | source | confidence |
|---|---|---|---|
| "UCP (Universal Commerce Protocol) — Google + Shopify (open source)" | **Verified and understated.** Co-development is far broader than two companies; Google and Shopify are first-listed but Amazon, Microsoft, Meta, Salesforce, Stripe, Visa, Mastercard, PayPal, Klarna all appear. | https://ucp.dev/ | high |
| "ACP (Agentic Commerce Protocol) — OpenAI + Stripe (+ PayPal)" | **Verified** for OpenAI + Stripe and Apache 2.0. PayPal is **not** named on the ACP landing page — drop "(+ PayPal)" or re-source it. | https://www.agenticcommerce.dev/ | high (owners) / low (PayPal) |
| "AP2 … donated to the **FIDO Alliance** (Apr 2026)" | **Donation verified; date not verified.** ap2-protocol.org confirms the FIDO donation and ongoing FIDO working groups but states no date. Keep the donation, drop the month. | https://ap2-protocol.org/ | high / low on date |
| "AP2 … v0.2 (adds human-not-present payments)" | **Partially verified.** v0.2 exists and the docs show human-present *and* human-not-present flows (cards + x402). The specific "adds human-not-present" delta is not stated on the pages read. | https://ap2-protocol.org/ | med |
| "Its flagship deployment, ChatGPT Instant Checkout, was **shut down March 2026** … (~12–30 Shopify stores ever live)" | **UNVERIFIED — downgrade.** No primary source reached says this. What *is* verifiable is a structural pivot: ChatGPT commerce now leads with merchant feeds, "ensure ChatGPT's browser can reach your existing website", and plugins; checkout docs still exist under Plugins. The store counts look like secondary reporting. | https://developers.openai.com/commerce | low |
| "adopted by **Microsoft Copilot Checkout** (live in-chat checkout, US, Jan 2026) — PayPal/Stripe/Etsy" | **UNVERIFIED this pass.** No primary Microsoft or ACP source read. Note M365 Copilot *is* verified as an MCP Apps host, which is a different claim. | https://modelcontextprotocol.io/extensions/apps/overview | low |
| "**ECP (Embedded Commerce Protocol, born from Checkout Kit)** renders the merchant's own checkout inside agent surfaces" | **UNVERIFIED this pass.** The nearest verified construct is UCP's "Embed business checkout" capability (embed and render business checkout UI, bidirectional, address delegation). | https://ucp.dev/ | low |
| "Shopify Spring '26 opened it to every developer" / "Spec public (v2026-01-11)" | **UNVERIFIED this pass.** UCP exposes a versioning page but the version string and the Shopify edition claim were not read. | — | low |

---

## Player / project table

| name | what it is | buyer | price entry point | strength | limit | source |
|---|---|---|---|---|---|---|
| **A2UI (Google)** | Declarative JSONL generative-UI protocol + renderers (React, Angular, Lit, Flutter, SwiftUI, Compose) + agent SDKs (Py, TS, Dart). Apache 2.0. | Platform/AI eng building agent surfaces or hosting third-party agents | Free (OSS). No commercial tier found. | Only spec with real cross-platform native renderer coverage and named enterprise deployments (Atlassian, Bloomberg, Alation, ByteDance); explicitly catalogue-scoped for safety. | v1.0 is 9 days old; Gemini Enterprise, Lynx and Compose still on 0.9.1 → fragmentation; no authz/tenancy/theming. | a2ui.org spec v1.0; googleblog 2026-11-11 |
| **MCP Apps (MCP / OpenAI+Anthropic)** | MCP extension: `ui://` HTML resources in sandboxed iframes, JSON-RPC over `postMessage`. | Anyone shipping a connector/tool that needs UI | Free (OSS spec + `@modelcontextprotocol/ext-apps`) | Highest distribution: Claude (all plans), M365 Copilot, VS Code, Goose, Postman; OpenAI points new work here. | HTML-in-iframe = styling mismatch and heavier payloads; only `text/html`; non-HTML/native deferred. | blog.modelcontextprotocol.io 2025-11-21; modelcontextprotocol.io/extensions/apps/overview |
| **MCP-UI** | `@mcp-ui/server` + `@mcp-ui/client` SDKs; now an implementation of MCP Apps. | Devs needing prebuilt server/client helpers | Free (OSS) | Fastest path to an MCP App; multi-language helpers (TS, Python, Ruby). | Not a standard-setting body; superseded as the spec by MCP Apps; maintainership contested (see F2). | mcpui.dev/guide/introduction |
| **OpenAI Plugins (ex-Apps SDK)** | ChatGPT/Codex plugin platform: MCP server + skills + optional MCP Apps UI + `window.openai` extensions. | Merchants/brands wanting ChatGPT presence | Free to build; submission/review required | 800lb distribution; instant-checkout & file APIs not in the open spec. | **Abandoned its proprietary UI format**; new UI must use MCP Apps; plugin review + "keep tools useful without UI" constraints. | developers.openai.com/plugins/build/chatgpt-ui |
| **Vercel AI SDK** | Framework primitive: typed tool calls → React components in your own app. | Frontend/JS teams | Free (OSS) | Ubiquitous in Next.js shops; zero ceremony. | Not portable across hosts; no catalogue contract; no governance. | ai-sdk.dev generative-user-interfaces |
| **json-render (Vercel Labs)** | `@json-render/core` + `/react`: zod catalogue → JSON UI tree → streaming render, React + React Native, **code export**. | Same buyer as us, at the JS-framework layer | Free (OSS, npm) | **Direct architectural substitute** for our layout-document→renderer; 41 components, actions, data binding, export. | No tenancy, no permission projection, no audit/eval, no multi-tenant delivery. | json-render.dev |
| **AG-UI (CopilotKit)** | Event-based agent↔app runtime protocol; 1.0; TS/Py/.NET; carries A2UI/MCP-UI/Open-JSON-UI payloads. | Teams wiring agents into existing frontends | Free (OSS spec/SDKs) | Right layer: not competing with UI specs; already the "standard transport binding" for A2UI. | Carries layout, doesn't define it — value sits above and below it. | docs.ag-ui.com/introduction; a2ui.org spec v1.0 |
| **CopilotKit** | Commercial runtime for AG-UI: Intelligence (memory/channels/analytics), frontend SDKs, OpenBot. | Product teams shipping agent features | **$49/mo** (10K interactions), free dev edition, annual custom, AWS Marketplace | Proved you can charge above the free format — by selling *runtime + memory + channels*, not JSON. | Interaction-metered pricing is a ceiling for high-volume consumer surfaces; format itself is free elsewhere. | copilotkit.ai/pricing |
| **Thesys / OpenUI Cloud** | Hosted generative-UI API (JSON UI from prompts) + Reports/Artifacts API. | Apps embedding generative UI without building it | **$49/mo** (25K calls ≈ $0.002/call) → $499/mo (≈$0.001/call); $0.01/page for reports | Explicit price anchor: the generation step is worth ~$0.001–0.002/call. | Commodity positioning ("The Generative UI Company"), BYO-LLM, self-host tier signals margin pressure. | thesys.dev/pricing |
| **ACP (OpenAI + Stripe)** | Headless agentic checkout: checkout/payments/webhooks endpoints, capability negotiation, extensions. Apache 2.0. | Merchants/PSPs wanting agent-initiated orders | Free spec | Real PSP integration (Stripe Shared Payment Token); OpenAI first platform. | **Agent renders the UI** — merchant loses layout in agent surfaces; no component model at all. | agenticcommerce.dev/docs |
| **UCP (Google + 50 endorsers)** | Broad agentic-commerce protocol: Catalog, Cart, Checkout, Identity Linking, Order, Booking; REST/JSON-RPC; AP2/A2A/MCP built in. | Enterprises + platforms | Free spec | Largest coalition in the space; includes "embed business checkout" UI path and address delegation. | Spec is pre-consolidation in places; UI embedding is allowed but undefined → each platform reinvents it. | ucp.dev |
| **AP2 (Google → FIDO)** | Payment/checkout **mandates** as verifiable digital credentials; A2A + UCP extension. | PSPs, issuers, merchants needing non-repudiation | Free spec | Solves the "did the human authorise this" problem; governance now neutral (FIDO). | No UI, no layout, no presentation; requires credential infra. | ap2-protocol.org |

---

## So what for market entry

- **Stop selling "UI is JSON". Sell the three things all four standards refuse to own.** The format was commoditised in public, by Google and OpenAI+Anthropic, in the last 12 months. Any pitch whose headline is "layout document → renderer" now loses to a free npm install (`json-render`) or a free Apache-2.0 spec (A2UI v1.0). The sellable residue, in order of defensibility: **(1) permission-aware projection** (which components and actions a given role/tenant/user may see — no spec defines it, and A2UI's `@checks` are validation, not authorisation); **(2) catalogue curation under multi-tenant brand constraints** (A2UI v1.0 deleted `theme`, so brand fidelity is entirely the renderer's job — that is exactly what we already do); **(3) verification + eval + audit** (structural validators are standardised; semantic/business verification is not, and our eval + release control plane is the only thing in this survey that resembles it).
- **Ship A2UI v1.0 as an export target plus an MCP App wrapper inside one quarter — it converts three hostile platforms into distribution.** A2UI's web/Flutter renderers already run *inside* MCP Apps, and ACP-style agent surfaces will render UI we do not control anyway. Emitting A2UI costs four message types and a `catalogId`; wrapping in a `ui://` MCP App gets us into Claude (all plans), ChatGPT and M365 Copilot without owning a surface. Keep the internal layout document as our **IR** and never market it — the IR is the compiler, not the product.
- **Wedge on the segment the OSS packages cannot serve: multi-tenant, role-projected admin/workflow surfaces.** json-render and AI SDK assume one developer, one app, one catalogue, no tenancy. A2UI's `surfaceId` lifetime and `catalogId`-as-naming-convention offer no tenant boundary at build time. Our 17-domain, permission-projected, audit-bearing deployment is the thing a $49/mo OSS-plus-SDK competitor structurally cannot sell — price against **CopilotKit ($49/mo, interaction-metered)** but position against **"who approves what a component may do for this user"**, which is an admin/security buyer, not an AI dev.
- **Do not enter as a generative-UI API.** Thesys at **$0.001–0.002/call** and json-render at $0 are the price floor; there is no margin in the JSON. Their own self-host/VPC tier and CopilotKit's interaction metering both confirm the money is in runtime + governance + channels, not generation.
- **In commerce, bet on merchant-owned surfaces, not agent-rendered checkout.** ACP states plainly that "agents render the checkout UI" — in that flow our layout is displaced by the platform's, and no amount of JSON quality changes it. The durable commerce positioning is **UCP read-side + `/.well-known/ucp` discovery + embedded-checkout capability where the merchant's own UI is rendered**, which is the one commerce path where layout stays ours; AP2 is a verification add-on (mandate checking before fulfilment), never a UI story. Also: **drop the "ACB shutdown" narrative** from the market-entry doc until it is primary-sourced — the verifiable claim is a pivot to feeds/browser/plugins, which is enough to make the same strategic point.
- **Two ideas this kills outright:** (a) "**our proprietary agent-UI protocol**" as a product line — AG-UI + A2UI + MCP Apps + ACP already partition the stack and all are free; (b) "**component marketplace**" as a revenue line — Vercel Labs ships 41 production components free, with code export, and A2UI ships six platform renderers free.
- **One idea this revives:** a **version-normalisation layer** (A2UI 0.9.1 ↔ 1.0, A2UI ↔ MCP Apps ↔ json-render-shaped trees). Gemini Enterprise, ByteDance Lynx and Jetpack Compose are all still on 0.9.1 nine days after 1.0 shipped, and enterprise buyers cannot upgrade on our cadence. This is a real 12–18 month wedge with an expiry date — treat it as a land-and-expand entry, not a moat.

---

## Open questions

1. **Does Gemini Enterprise's "A2UI component gallery" accept a customer-supplied catalogue, or only Google's set?** If only Google's, our catalogue cannot travel into Gemini and the "one catalogue, many surfaces" pitch collapses for Google surfaces. (`a2ui.org` allows custom catalogues; Gemini Enterprise docs were not read.)
2. **How long will A2UI 0.9.1 and 1.0 coexist in the wild?** Gemini Enterprise and Lynx on 0.9.1, Compose pending. Needed to size the normalisation wedge and its expiry.
3. **Can an MCP Apps host filter components per user?** No evidence either way; the extension's security model is host consent for tool calls, not per-user rendering policy. This is the load-bearing assumption behind the permission-aware-rendering wedge.
4. **Is ChatGPT actually an MCP Apps host today?** OpenAI's docs say it implements the standard; the MCP client matrix lists Claude, Claude Desktop, VS Code Copilot, M365 Copilot, Goose, Postman, MCPJam, Archestra.AI — but **not ChatGPT**. One of the two is out of date; resolve before quoting distribution numbers.
5. **What is Open-JSON-UI, and is it live?** AG-UI attributes it to OpenAI as an open standardisation of an internal declarative schema; `open-json-ui.dev` does not resolve and no primary OpenAI page was found. Could be an abandoned fourth format — worth one more look before it appears in a competitor deck.
6. **Did ChatGPT Instant Checkout actually shut down, and when?** Current OpenAI commerce docs still carry a "Product checkout spec" and "Checkout API reference" under Plugins while leading with feeds/browser. Need a changelog or deprecation notice to settle it.
7. **Who maintains MCP-UI?** MCP project says community (Salomon/Yosef); AG-UI says "Microsoft + Shopify". If Microsoft/Shopify have taken stewardship, the MCP Apps roadmap is effectively vendor-controlled — relevant to how safe it is to build on.
8. **UCP "embed business checkout": what does the merchant actually serve?** If it is HTML/iframe (ECP-shaped), then our renderer is bypassed there too; if it consumes structured data, it is our best commerce surface. The `ucp.dev` capability page was not read in depth.
9. **Is there any commercial support/trademark gate on A2UI or MCP Apps** (certification, conformance marks) that a vendor could monetise? None found; absence suggests no.

---

## Source list

Primary sources read for this track (14 pages, all accessed 2026-11-20):

1. Google Developers Blog — *Introducing A2UI: An open project for agent-driven interfaces*, 2025-12-15 — https://developers.googleblog.com/introducing-a2ui-an-open-project-for-agent-driven-interfaces/
2. Google Developers Blog — *A2UI 1.0: Build delightful, fast, reliable, agentic experiences*, 2026-11-11 — https://developers.googleblog.com/a2ui-10-build-delightful-fast-reliable-agentic-experiences/
3. A2UI — *v1.0 Protocol Specification* (created 2025-11-20, updated 2026-06-08) — https://a2ui.org/specification/v1.0-a2ui/
4. MCP Blog — *MCP Apps: Extending servers with interactive user interfaces* (SEP-1865), 2025-11-21 — https://blog.modelcontextprotocol.io/posts/2025-11-21-mcp-apps/
5. Model Context Protocol — *MCP Apps overview* + client support — https://modelcontextprotocol.io/extensions/apps/overview
6. MCP-UI — *Introduction* (wire format, SDKs) — https://mcpui.dev/guide/introduction
7. OpenAI Developers — *Add UI to your MCP server* (Plugins) — https://developers.openai.com/plugins/build/chatgpt-ui
8. OpenAI Developers — *Commerce in ChatGPT* — https://developers.openai.com/commerce
9. AG-UI — *AG-UI Overview* (modified 2026-11-12) — https://docs.ag-ui.com/introduction
10. AG-UI — *Generative UI / AG-UI and Generative UI Specs* — https://docs.ag-ui.com/concepts/generative-ui-specs
11. Vercel — *AI SDK UI: Generative User Interfaces* — https://ai-sdk.dev/docs/ai-sdk-ui/generative-user-interfaces
12. Vercel Labs — *json-render: The Generative UI Framework* — https://json-render.dev/
13. CopilotKit — *Pricing* — https://www.copilotkit.ai/pricing
14. Thesys / OpenUI Cloud — *Pricing* — https://www.thesys.dev/pricing
15. Agentic Commerce Protocol — landing + *Introduction* docs — https://www.agenticcommerce.dev/ and https://www.agenticcommerce.dev/docs
16. Universal Commerce Protocol — https://ucp.dev/
17. AP2 — *Agent Payments Protocol documentation* — https://ap2-protocol.org/
18. Anthropic/Claude — *Your favorite work tools are now interactive connectors inside Claude* (MCP Apps), 2026-01-26 — https://claude.com/resources/articles/interactive-tools-in-claude

Repo documents consulted for claim verification (not edited):

- `docs/2026-08-22/AI-AGENTIC-COMMERCE-FUTURE.md` (ACP/UCP/AP2 claims; §F7 above)
- `docs/2026-08-22/COMMERCE_ENGINE_GAP_ANALYSIS.md`, `docs/2026-09-14/AUDIT-PRODUCT-HISTORY.md` (implementation-status caveats)

### Unverified / assumption

| item | why unverified | how to close |
|---|---|---|
| ChatGPT Instant Checkout shutdown date (Mar 2026) and "~12–30 Shopify stores" | No primary source reached; current docs are silent. Likely secondary reporting. | OpenAI changelog/deprecation notices; Stripe agentic-commerce docs. |
| Microsoft Copilot Checkout on ACP (Jan 2026, US, PayPal/Stripe/Etsy) | No Microsoft or ACP primary page read. | Microsoft 365 Copilot release notes; ACP changelog. |
| ECP (Embedded Commerce Protocol / Checkout Kit) as a named standard | Not found on ucp.dev or agenticcommerce.dev pages read. | Search for Shopify Checkout Kit / ECP docs directly. |
| UCP spec version `v2026-01-11`; Shopify Spring '26 developer opening | UCP versioning page not read; Shopify newsroom not read. | ucp.dev/versioning; shopify.com/news spring-26. |
| Open-JSON-UI (OpenAI declarative schema) | Domain dead; only AG-UI's third-party attribution. | OpenAI docs search; GitHub `openai/open-json-ui` if it exists. |
| PayPal as ACP co-owner | Not named on ACP landing page. | ACP GitHub contributors; PayPal developer blog. |
| AP2 donation date (repo says Apr 2026) | ap2-protocol.org confirms donation, states no date. | FIDO Alliance press release. |
| Whether ChatGPT is an MCP Apps host | OpenAI docs assert it; MCP client matrix omits it. | MCP extension support matrix page. |
| Thesys/C1 "C1" model naming | Site now brands as OpenUI Cloud; the "C1" model name was not seen on the pricing page. | thesys.dev blog / OpenUI docs. |
