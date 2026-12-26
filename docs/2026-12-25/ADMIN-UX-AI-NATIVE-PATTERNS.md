# AI-native admin UX — patterns, guardrails and where to apply them

**Status:** recommendation only. No code, prompts, model policy or UI changed.
**Date:** 2026-12-25. **Baseline:** `main @ 91a362dd`.
**Question:** what does "AI-native admin" mean in practice for Noname, without turning the console
into a chat app or letting a model make consequential changes?

## Short answer

AI-native is a **property of the workflow**, not a chat box: the operator states an intent in their
own words, the system prepares a **reviewable artifact** in the existing structured editor, and the
human applies/publishes it. It is also **explanatory**: the operator can ask "why did this happen?"
on a flag, a trace, an order, an audience decision or a failed run and get an answer grounded in the
same data they are looking at.

The strongest precedents are:

- **Generate in place, review in the normal editor.** Notion's slash commands create blocks in the
  page; Strapi's AI translations are an option on the normal locale workflow, with explicit model
  choice and a warning about overwriting manual edits. ([Notion slash commands](https://www.notion.com/help/guides/using-slash-commands),
  [Strapi AI-powered i18n](https://docs.strapi.io/cms/features/internationalization))
- **Agent as a teammate, not a separate app.** Linear lets an agent be assigned an issue or
  @-mentioned; the agent operates in the same object model. ([Linear agents](https://linear.app/docs/agents-in-linear),
  [Linear Agent](https://linear.app/docs/linear-agent))
- **Agent work is triaged by closeness to done.** Sentry's Inbox splits assigned issues into
  Fix applied / Fix proposed / Diagnosed / Assigned, shows a preview with next actions and sends
  only the issues assigned to the user or their team. ([Sentry Inbox](https://docs.sentry.io/product/issues/inbox))
- **Natural language is a convenience layer over a deterministic query surface.** PostHog exposes
  cohorts through its MCP server, but the cohort itself is still a typed rule and has a History tab.
  ([PostHog cohorts](https://posthog.com/docs/data/cohorts))

The existing Noname implementations already match this: Forms "Describe it" produces a proposal
which is applied as a draft, not published; Workflows "Generate with AI" creates an editable draft;
Agents create proposals that a separate review queue applies with the draft-kind permission. The
recommendations below extend that shape — they do not replace it.

## 1. The seven patterns worth adopting

### 1.1 One entry — "Ask AI" — with page context

**What:** one quiet control in the top bar opens an assistant with the current route, the selected
record and the user's visible permissions as context. It can navigate, explain, draft or propose an
action. It is not a permanent panel.

**Borrow:** Linear Agent opens with `⌘/Ctrl+J` and can answer about the workspace; GitHub's command
palette is context-scoped and navigates anywhere the user has access; Notion's slash commands are
available where the user is writing. ([Linear Agent](https://linear.app/docs/linear-agent),
[GitHub command palette](https://docs.github.com/en/get-started/using-github/github-command-palette),
[Notion slash commands](https://www.notion.com/help/guides/using-slash-commands))

**Noname shape:** `Ask AI` in the top bar; contextual "Ask about this" in page headers (routes,
orders, flags, traces, workflows, runs, agents). One shared conversation surface; no per-page copies.

### 1.2 Generate → review → apply/publish (never generate → live)

**What:** every generative action opens with a description field and ends with a **draft** in the
normal editor. Apply is explicit; publish is a separate explicit action.

**Borrow:** Forms already does "describe → proposal diff → apply as draft". Workflows does
"describe → proposal → create draft". Strapi's automatic translation shows exactly what it will
overwrite and when it runs. ([Strapi AI i18n](https://docs.strapi.io/cms/features/internationalization))

**Rules:**

- the button says **Create draft with AI**, not "Save" or "Generate";
- the diff is against the current draft, not against "nothing";
- the generated artifact is editable before Apply, including for the fields the model was confident
  about;
- do not silently chain another AI action after Apply.

### 1.3 Explain with citations, not confidence theatre

**What:** an explanation answers a real operator question and links back to the evidence (span,
rule, event, audit row, order field, server validation message). It is a **read-only** action.

**Borrow:** Sentry's preview pane keeps actions, linked pull requests, Autofix summary and activity
in one place; Linear's agent works from the issue's actual objects. ([Sentry Inbox](https://docs.sentry.io/product/issues/inbox),
[Linear Agent](https://linear.app/docs/linear-agent))

**Noname applications:**

- "Why does this flag evaluate to this value for this subject?" — cite the matched rule and priority.
- "Why did this visitor match this audience?" — cite the rule version, activity and time window.
- "Why did this run fail / wait?" — cite the run event, step, error and linked child run.
- "Why can this person edit this folder?" — cite the team and binding; never invent a permission.
- "Why is this order in this state?" — cite status history, payments, fulfillments and refunds.

The answer must not be the only way to obtain the fact: the underlying list/detail must still show
it. An explanation is a convenience, not a source of truth.

### 1.4 Agent review as triage, not as a table of links

**What:** a review queue is a two-pane workspace: the list is grouped by readiness and filters to
the reviewer's responsibility; selecting a row shows the artifact, diff, provenance and actions in
the preview pane. Apply requires the existing right; review alone never applies.

**Borrow:** Sentry Inbox's progress sections + preview pane; Linear Inbox's Priority tab; Notion's
inbox actions. ([Sentry Inbox](https://docs.sentry.io/product/issues/inbox),
[Linear Inbox](https://linear.app/docs/inbox),
[Notion inbox](https://www.notion.com/help/updates-and-notifications))

**Noname shape:**

```text
Review queue                                      Filters: [Needs my review ▾] [Kind ▾]
┌──────────────────────────────────┬─────────────────────────────────────────────────────┐
│ Needs my review (3)              │ Draft: Winter campaign — May newsletter            │
│  ● Agent run · 2m                │ Run by · kind · why it is waiting                  │
│  ● Agent run · 18m               │ ── Proposed change ──                             │
│ Waiting for another reviewer (2) │ [diff / rendered preview]                         │
│  ○ Agent run · 1h                │ Provenance: agent, model, sources, run link       │
│                                  │ [Open run] [Request changes] [Approve] [Apply]    │
└──────────────────────────────────┴─────────────────────────────────────────────────────┘
```

The top-bar inbox carries a **Needs review** count and a destination. The `/admin/settings/agents/review`
route remains the deep link; the entry point is not a `nav: false` secret.

### 1.5 Inbox triage with an AI summary only on request

**What:** the inbox separates "needs you" from "updates", groups by what is actionable, and offers
an on-demand "Summarize unread" or "Explain these". The AI summary is a layer; it never hides,
archives or re-prioritizes a notification without a visible choice.

**Borrow:** Linear's Priority tab separates attention from other updates and lets the user configure
the priority filter; GitHub's inbox has filters, unread and read; Notion's inbox groups by page and
thread. ([Linear Inbox](https://linear.app/docs/inbox),
[GitHub inbox](https://docs.github.com/en/subscriptions-and-notifications/how-tos/viewing-and-triaging-notifications/managing-notifications-from-your-inbox),
[Notion inbox](https://www.notion.com/help/updates-and-notifications))

**Noname v1:** unread/read only; no AI auto-ranking. V2 (with server fields): a transparent priority
class computed from `trigger`/category, not from a black-box model. A summary is a user-triggered
button.

### 1.6 AI helps choose models and providers without hiding the trade-off

**What:** "Which model should I use for form drafts?" produces a recommendation with cost, latency,
context, data-governance and availability, plus a **Preview change** and an explicit **Set default**.
It does not silently switch the route.

**Borrow:** the accepted AI settings research already established credential source, one default
route, fetch-and-allowlist and usage. The AI layer should explain that evidence, not replace it.
([AI settings research](../2026-12-25/RESEARCH-OSS-AI-SETTINGS-PRECEDENT.md))

### 1.7 AI is permission-scoped and audit-visible

**What:** the assistant is a UI over the same capability checks. It cannot "ask" indirectly for
something the user cannot do, cannot take an action without the same confirmation a human would
get, and every applied generation records the human actor, agent/model, source and artifact.

**Borrow:** Linear's agents have granted scopes; PostHog exposes typed tools over MCP; Sentry's
Inbox is gated by the Seer product, not by prose. ([Linear agent platform](https://linear.app/docs/agents-in-linear),
[PostHog cohorts](https://posthog.com/docs/data/cohorts),
[Sentry Seer](https://docs.sentry.io/product/ai-in-sentry/seer))

**Noname rule:** "AI generated" is not a permission bypass. The human still needs the write/apply
permission the existing panel requires; the assistant can only propose within the actor's grant.

## 2. Where it should appear first

| Surface | Highest-value AI action | Why this one | Not this |
|---|---|---|---|
| Admin top bar | Ask about the current page / find an object / summarize unread | One entry, high recall; no permanent panel | An auto-opening chat window |
| Review queue / Agents | Explain a draft; request changes; summarize a run | The product is agent-native; review is the bottleneck | Auto-apply drafts to raise throughput |
| Forms | Describe → draft; translate; summarize responses (with privacy) | Existing accepted pattern; results are human-centred | Guessing why a submission exists |
| Workflows | Generate draft; explain a failed run; propose a fix in the editor | Existing accepted pattern; failure triage is high value | Auto-publishing a fix |
| Feature flags | "Who would be affected?" from the evaluation endpoint; explain a value | Targeting is hard to reason about; evaluation is deterministic | Auto-rollout to 100% |
| Traces / replay | Explain a slow/error trace; summarize a session with an explicit privacy boundary | Operator time sink; evidence is in the data | Hiding the raw trace or the masked session |
| Orders | Draft a customer update; explain status; summarize activity | Customer-facing text benefits from a draft; money actions stay manual | Auto-refund/cancel/fulfill |
| Routes/Layouts/Content | "Create a draft variant from this layout/route/content"; translate; suggest alt text | Natural language is the authoring layer; the visual editor remains the review surface | Shipping a generated spec without preview |
| Auth settings | Explain what a sign-in policy change would mean (no auto-change) | Policy is easy to misread; a risk explanation helps | Handling a secret in an LLM prompt |
| Audiences | Convert a plain-language audience description into a draft rule; explain a match | Rule notation is the barrier; PostHog shows typed rules remain | Letting a model decide membership at request time |

## 3. Guardrails (non-negotiables)

1. **Draft first, human Apply/Publish.** No AI action writes directly to a live/published object.
2. **Same permissions.** The assistant runs under the actor's grants; no model-mediated escalation.
3. **No secrets in prompts.** Provider keys, webhook secrets, password-reset tokens and raw PII stay
   out of model context unless a specific, consented feature says otherwise; privacy masking applies
   to replay/trace/session text.
4. **Citations over tone.** Every factual explanation names the source record/field/rule/span, or it
   says it cannot determine the answer.
5. **Unknown is an answer.** "I can't tell from this data" is better than a plausible guess. Make
   missing data an explicit state.
6. **No dark-pattern AI copy.** "AI thinks you should…" is not a confirmation. The consequence and
   the actor stay explicit.
7. **One entry, not noise.** No permanent assistant panel; no auto-suggest banners on every page; no
   chat pop-up on login. The quiet entry is a top-bar control plus contextual page actions.
8. **Undo/rollback at the artifact level.** If an applied AI change cannot be reversed by the normal
   product version history (workflow version, form revision, layout draft), it is not ready to ship.
9. **The deterministic path must remain complete.** A user with no AI access can still perform every
   essential task. AI is an accelerator, never the only route.
10. **Measure usefulness, not usage.** Track acceptance/edit distance/abandonment on generated
    drafts; an increase in "Apply" after a large rewrite is not necessarily success.

## 4. Anti-patterns observed or plausible

| Anti-pattern | Why it is wrong here | Precedent that shows the better shape |
|---|---|---|
| A persistent "AI assistant" card in every panel | Consumes the canvas, competes with the task, and trains users to ignore it | Linear/GitHub/Notion expose a shortcut/entry, not a permanent pane |
| "Generate and save" | Blurs draft vs live and removes review | Strapi's AI translations state what they will overwrite; Noname Forms applies a draft |
| Showing all AI as a chat with no structured result | The artifact belongs in the structured editor; conversation is not a data model | Notion creates blocks; Linear creates/updates issues |
| AI triage that silently hides notifications | Users cannot tell why an item disappeared; trust collapses | Linear lets users configure Priority; GitHub lets users filter/sort and keep saved/done views |
| Natural-language rule evaluation at request time | Non-deterministic targeting, unreviewable membership | PostHog cohorts are typed rules with history; Unleash has typed strategies |
| AI-only empty states | A tenant without LLM credentials sees a dead end | AI research already requires templates/manual fallbacks |
| Confidence percentages on consequential actions | They are not calibrated and do not transfer responsibility | Sentry shows actions and evidence, not "82% safe" |
| Model name as the primary explanation | Operators need what/why/impact, not a vendor model card | Explain in task terms; model is provenance, not the headline |

## 5. What "AI-native" should feel like in a walk

A strong walk for this console would look like:

1. Open the inbox after a form submission. The item says who submitted, which form, and opens the
   submission. The AI summary button is there but not auto-running.
2. Open an agent review. The list is grouped by needing-you vs waiting. The preview shows the diff,
   source and run; the Apply button requires the real permission.
3. Open a slow trace and ask "what made this slow?" The answer names the service/span and links to
   it; the raw trace is still one click away.
4. Open a flag and ask "who gets this?" The answer uses the evaluation data and names the rule;
   no model guesses membership.
5. Create a form or workflow from a sentence. The result is a draft in the normal editor, with a
   visible proposal diff; nothing is published automatically.
6. With the model unavailable, every one of the above still has a manual route and the page says
   what is unavailable rather than silently offering nothing.

## 6. Rollout and measurement

- **Stage 1 (now):** unify the entry points: top-bar Ask AI, page-header contextual actions, review
  queue triage. No new generative powers.
- **Stage 2:** add read-only "explain" actions where deterministic data exists (flags, runs,
  audiences, traces, orders). Ship citations and "cannot determine" states.
- **Stage 3:** add generative drafts in Layouts/Content/Auth (translate, propose, summarize) using
  the Generate → Review → Apply pattern already proven by Forms/Workflows.
- **Stage 4:** only if the data supports it, a summary/triage layer in the inbox with explicit
  user-controlled filtering and provenance.

Measure: time-to-first-action on a new tenant, review-queue cycle time, percentage of AI drafts
accepted without a rewrite, number of "explain" answers that cite a source, abandonment when data is
missing, and support/ticket themes. Never use raw prompt/response volume as the success metric.

## 7. Sources

- [Notion slash commands](https://www.notion.com/help/guides/using-slash-commands)
- [Linear Agent](https://linear.app/docs/linear-agent), [Linear agents](https://linear.app/docs/agents-in-linear),
  [Linear Inbox](https://linear.app/docs/inbox)
- [Sentry Seer](https://docs.sentry.io/product/ai-in-sentry/seer), [Sentry Issues Inbox](https://docs.sentry.io/product/issues/inbox)
- [GitHub command palette](https://docs.github.com/en/get-started/using-github/github-command-palette)
- [Notion updates and notifications](https://www.notion.com/help/updates-and-notifications)
- [PostHog cohorts](https://posthog.com/docs/data/cohorts)
- [Unleash activation strategies](https://docs.getunleash.io/concepts/activation-strategies)
- [Strapi AI-powered internationalization](https://docs.strapi.io/cms/features/internationalization)
- [Supabase prompt-your-agent PR](https://github.com/supabase/supabase/pull/54165)
- Existing [AI settings OSS precedent research](../2026-12-25/RESEARCH-OSS-AI-SETTINGS-PRECEDENT.md)
