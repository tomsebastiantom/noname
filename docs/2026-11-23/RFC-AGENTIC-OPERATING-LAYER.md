# RFC: the agentic operating layer — agents that author, the platform that enforces

**Status:** proposal · **Date:** 2026-11-23 · **Author:** lead · **Companions:**
[COMMUNICATION-LAYER](COMMUNICATION-LAYER.md), [WORKFLOW-BUILDER](WORKFLOW-BUILDER.md), [MOAT-AND-EXECUTION](../2026-11-21/MOAT-AND-EXECUTION.md)

**One sentence:** the platform already has permissioned capabilities, a workflow engine, audiences, a notification layer, a
renderer and an evidence log — so "agentic" here means **agents that can author and operate a real business system, with
approval, budget and rollback**, not a chat box that writes messages.

---

## 1. What the market means by "agentic" (and what it leaves out)

- **Knock** sells "agentic customer engagement": you prompt Claude/ChatGPT/Cursor and it builds a messaging flow via an
  **MCP server** and CLI ([knock.app](https://knock.app), read 2026-11-23). The agent's scope is *messages*.
- **Novu** ships an open-source notification platform with `<Inbox />`, workflows, digest/throttle and a $30/mo entry
  ([novu.co/pricing](https://www.novu.co/pricing/)). Agents, if any, are an assist on top of the same scope.

Neither agent can change what a visitor sees, edit a record, pause a workflow or answer "why did orders drop". They author
**notifications**. Our opening is the rest of the business.

## 1b. The market frame: this is **engagement**, not infrastructure

If the product is "email + personalization + segmentation + communication, agentic", then the buyer will compare it to
the engagement suites — so price and position against them, not against Knock.

| Product | Entry price | What is included | Who it is for |
|---|---|---|---|
| **Klaviyo** | Free 250 profiles; **Email $20/mo**, Marketing $25/mo (promo $1); SMS and push add-ons; above 150k profiles custom | campaigns, **flows**, **segmentation**, **A/B testing**, SMS, push, `Composer` AI and a **`Customer Agent`** (10 resolutions/mo free) | ecommerce brands with a Shopify store and a marketer |
| **Novu** | **$30/mo** Pro (OSS, self-host at Enterprise) | notification workflows, inbox/preferences components, digest/throttle | SaaS engineers |
| **Knock** | **$250/mo** Starter | workflows, broadcasts, in-app feeds and guides, MCP agents | SaaS product teams |
| **Customer.io / Braze / Mailchimp** | ~$100+ / enterprise / $13+ | lifecycle messaging, journeys | marketing teams |

**Read it honestly:** segmentation, flows, A/B and an AI agent are already at **$20–25/mo** in Klaviyo. So "agentic email +
segmentation" is not a new market — it is the most crowded category in SaaS, and the low end is free.

**The only defensible version for us is scope and operator:**

> *"Your site, store, bookings and members, and the messages that follow — one system, set up by an agent, for the person
> who runs the business — not for a marketer with five tools."*

Klaviyo needs a store (Shopify) **and** a marketer. Our buyer has the business, no store platform, and no marketer. That is
why this ships **inside the vertical at $99–299**, not as a $20 email tool with a competitor's ten years of deliverability
behind it.

**The agent is not the moat either** — Klaviyo ships `Customer Agent` and `Composer` at $20/mo. The moat is the scope: the
agent can change the page, the workflow, the segment and the record, then prove what it changed.

---

## 1c. "Why not just let Claude build everything?"

**Because that is the design — and it is also the commodity.** Separate what the model can author from what the business
needs to exist.

| Claude (or any agent) can author | Only the runtime can provide |
|---|---|
| layouts and pages (JSON) | tenants, domains, TLS |
| content, copy, translations | auth, permissions, per-session projection |
| machine definitions — the workflows | execution, retries, delays, idempotency |
| audience rules, templates, migrations | records, audit, delivery events, rollback |
| the step list of an automation | payments, refunds, inventory, payouts |
| a vertical's first draft | uptime, support, and the person who answers at 3am |

**The generation half is already free.** Base44 sells unlimited apps from **$16/mo**, Lovable Pro is **$25/mo**, Shopify
builds a store by chatting, and Sharetribe's own vibe-code experiment still needed **160–260 hours** and shipped a
checkout that let a $1 booking through ([W2](../2026-11-21/research/W2-business-in-a-box-market.md)). If "Claude can build
it" were the product, the product would cost $16.

**So the correct split is:**

- **Use Claude to build the factory:** author the vertical template, then author each customer's instance from it. That
  is exactly P0–P1 of this RFC, and it is why vertical #2 can cost days.
- **Never ship unreviewed agent output:** drafts go through `agent_drafts` → eval → approval → apply. The failures we
  already have evidence for (a $1 checkout, missing RLS exposing data) are exactly what "let it build everything and
  ship it" produces.
- **Sell the runtime, not the generation:** the buyer is not paying for the code; they are paying for a system that runs,
  keeps records, and can be fixed.

**The one-line answer:** yes, use Claude to build everything *that is data*; the business is everything that is not.

---

## 2. What already exists here (the raw material)

| Layer | Where | What an agent can do with it |
|---|---|---|
| **Tools with permissions** | `domains/capabilities` (commands/queries, permission + extension + idempotency policy) | the *only* way an agent should act — never raw DB |
| **Agent runtime** | `domains/agent` — `agentTasks`, `registeredAgents`, `agentTokenGrants`, Mastra executor, guards, scope, artifacts, `mock-orchestrate` | task lifecycle, per-org agent registry, token grants |
| **Existing tools** | `mastra/tools/*` — `generate-layout-draft`, `generate-content-draft`, **`generate-machine-draft`**, `patch-layout-draft`, `update-draft-field`, `read-document`, `read-analytics`, `nango-trigger`, `list-folder-documents` | drafts for pages, content and **workflows** already exist |
| **Live co-editing** | `collab/agent-*-collab-session.ts` | an agent can edit *with* a human in the same document |
| **Workflow engine** | `domains/machines` (versioned definitions, guards, transitions) | an agent authors a workflow; the engine runs it deterministically |
| **Segmentation** | `domains/audiences` (definitions, versions, membership, experiences, attribution) | agents target and measure by audience |
| **Delivery** | `domains/notifications` (`notify()`, preferences, inbox, delivery events) | agents send on real channels with real preference handling |
| **Renderer** | json-render specs + catalogue | every agent UI, preview and in-app banner is the same JSON |
| **Approval + audit** | `domains/release`, `domains/eval`, `domains/evidence`, `task-review-guard.ts` | drafts are reviewed, transitions recorded, rollbacks possible |
| **Budgets** | `agentTokenGrants` | per-org token grants already exist |

**So the RFC is not "build an agent platform". It is "connect what exists into one loop, and remove the four things that
block it".**

## 3. The loop

```
human intent ──▶ agent (scoped tools) ──▶ DRAFT (layout | content | machine | audience | template)
                                             │
                                             ▼
                                   review / eval / approval   ← human or policy
                                             │
                                             ▼
                              APPLY (live state) ──▶ EXECUTE (machines + notifications + audiences)
                                             │
                                             ▼
                                   EVIDENCE (who approved what, what changed)
```

Four rules make this safe and worth selling:

1. **Tools are capabilities.** An agent gets a tool allowlist per agent type; every call is permission-checked with the
   acting user's session, idempotent, and tenant-scoped. No agent ever holds a database handle.
2. **Agents write drafts, never live state.** Applying a draft is a separate, reviewable transition — the same gate pages
   already go through.
3. **Every action is recorded.** Tool call → task → draft → approval → applied version. That is how "the agent did it" is
   answerable six months later.
4. **Budgets and kill switches are per tenant, per agent.** `agentTokenGrants` + per-run action caps + a global off switch.

## 4. The agent catalogue (what we can actually build, in order of leverage)

| # | Agent | Input | Output (draft) | Tools | Why it matters |
|---|---|---|---|---|---|
| 1 | **Automation agent** | "when an order is paid, email the receipt, and if unopened in 2 days, text them" | `machines` definition + notification templates + audience rule | `generate-machine-draft`, template draft, `read-document` | turns the step-list builder into a sentence; the vertical now sells "automations" |
| 2 | **Site builder agent** | "a landing page for a spring promo, French and English" | layout + content drafts per locale | `generate-layout-draft`, `generate-content-draft`, `patch-layout-draft` | already exists; productise it as the onboarding flow |
| 3 | **Audience agent** | "people who bought twice but nothing in 60 days" | audience definition version, validated on a sample | audiences rules + `read-analytics` | segmentation without an analyst |
| 4 | **Migration agent** | a Kajabi/WordPress URL or export | content map + page drafts + redirect list | `read-document`, content/layout drafts, nango | the "we move you in a week" offer, automated |
| 5 | **Localization agent** | existing pages + target locales | translated content drafts, flagged legal pages | content drafts + locale-aware documents | the per-market multiplier, without a translator for the first pass |
| 6 | **Ops agent** | "chase unpaid invoices" | queued messages + escalation steps, capped per run | `notify()`, machines, audiences | the operating-layer promise: the system *does* the follow-up |
| 7 | **Analyst agent** | "why did orders drop last week?" | a written answer with queries and segments | `read-analytics` (read-only), audiences | read-only agent, zero risk, immediate value in demos |
| 8 | **Inbox/reply agent** | inbound message | a draft reply for a human to send | inbox items, templates | support without hiring |

**Start with #1 and #2.** #1 is the product that does not exist anywhere at our price; #2 already mostly exists and is
the fastest demo.

## 5. Interfaces and data

**New tables (small):**

- `agent_drafts` — `id, org_id, agent_task_id, kind (layout|content|machine|audience|template), payload jsonb,
  status (draft|approved|applied|rejected), applied_ref, created_at`
- `agent_budgets` — `org_id, agent_type, monthly_token_cap, per_run_action_cap, enabled` (extend `agentTokenGrants`)
- *(reuse)* `agent_tasks`, `registered_agents`, `evidence_records` for the audit trail.

**Approval path:** `draft → review (task-review-guard + permission) → apply (capability) → evidence record`. Rejections
keep the draft for editing; applied drafts keep `applied_ref` so a revert is a normal release rollback.

**MCP server (parity with Knock, cheap for us):** the tool registry already has `name/description/schema/execute`
(`domains/agent/tools.ts`). Exposing it as an MCP endpoint with an org-scoped token is a bounded project — and it means
Claude/ChatGPT/Cursor can drive *our* platform the way they drive Knock, but with our tool surface (pages, workflows,
audiences), not just messages.

**UI:** one copilot surface, rendered with json-render: conversation + draft preview (side-by-side diff) + approve/reject +
"what will change" summary. Inline in the editor and in the admin.

## 6. Safety, and the four things that block it today

| Risk | Mitigation |
|---|---|
| Prompt injection through tenant content | content is data, never instructions; tool allowlist per agent; no secrets in prompts; generated drafts are reviewed |
| Privilege escalation | capability permission check uses the *acting user's* session, not the agent's |
| Cost blowout | per-tenant budgets, per-run action caps, model routing (cheap model for drafts, better for planning) |
| Hallucinated workflows | machine drafts must validate against the machine schema + eval before apply; a rejected draft costs nothing |
| Cross-tenant leakage | every tool call carries `org_id` from the session; no global queries |

**The four blockers to remove:** (1) no `agent_drafts` table (drafts live inside task artifacts today), (2) no MCP
endpoint, (3) `generate-machine-draft` is not wired to the builder's apply path, (4) no per-agent budget enforcement in the
executor.

## 7. Phasing

| Phase | Scope | Effort | Exit test |
|---|---|---|---|
| **P0** | `agent_drafts` + apply/revert path; wire `generate-machine-draft` into the step-list builder; review UI in json-render | 2 weeks | a non-technical operator writes one automation in a sentence, approves it, and it runs |
| **P1** | MCP endpoint + org tokens; Automation + Site builder agents productised in onboarding | 2 weeks | Claude builds a 2-step automation against a real tenant, with a human approval step |
| **P2** | Audience + Migration agents; budgets enforced; evidence on every apply | 3 weeks | "move me off Kajabi" runs end-to-end with a human checking the diff |
| **P3** | Analyst + Ops agents; policy approvals (auto-approve low-risk drafts) | 3–4 weeks | 60% of automation drafts are approved without edits |

## 8. Open questions (the owner decides)

1. **Autonomy level at launch:** every draft human-approved (recommended), or auto-apply for content-only changes?
2. **Is the MCP endpoint a product?** "Bring Claude to your site" is a strong demo and a distribution channel; it also
   means supporting other agents' quirks.
3. **Does the agent layer get its own SKU** (e.g. $49/mo "automations"), or is it part of every vertical?
4. **Which vertical ships first** with #1–#2 — the directory, or the creator store?

## 9. Why this is defensible

Knock and Novu can copy the MCP endpoint in a sprint. They cannot copy the *scope*: our tools change pages, workflows,
audiences and records inside a multi-tenant system that already enforces permissions, approvals and rollback. The moat is
the same one from [MOAT-AND-EXECUTION](../2026-11-21/MOAT-AND-EXECUTION.md): **the operating layer, not the agent**.

---

## Appendix — files this RFC touches

- `packages/server/src/domains/agent/` — runtime, tools, tasks, registry, review guard
- `packages/server/src/domains/capabilities/` — the tool surface (permissioned)
- `packages/server/src/domains/machines/` — workflow definitions the automation agent authors
- `packages/server/src/domains/audiences/` — segments, experiences, attribution
- `packages/server/src/domains/notifications/` — delivery, preferences, inbox
- `packages/verticals/src/commerce/` — the reference vertical package
- `packages/layout-defaults` + json-render specs — every UI, preview and banner
