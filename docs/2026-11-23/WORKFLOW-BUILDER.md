# A visual workflow builder on json-render — Knock's product, our buyer

**Date:** 2026-11-23 · **Question:** Knock/Novu sell a visual notification-workflow builder. We have json-render, a machines
engine and a notification layer. Do we build the same thing — and is that a new market?

---

## 1. The market, priced (read 2026-11-23)

| Product | Free | Paid entry | Top self-serve | What the money buys |
|---|---|---|---|---|
| **Knock** | $0, 10k messages | **Starter $250/mo** (50k messages, then $0.005 each) | Enterprise custom | workflows, batching/digests, conditional sending, preferences, **in-app feeds and guides**, per-tenant branding and i18n **only at Enterprise** |
| **Novu** | $0, 10k runs | **Pro $30/mo** (30k runs) | **Team $250/mo** (250k) | all channels incl. push/chat, delay/digest/throttle, HTTP step, code-first workflows, `<Inbox />` and `<Preferences />` components, **open source + self-hosted at Enterprise** |

Two things to notice. **The price anchor is $30/mo** (Novu Pro) and **$250/mo** is where both land for a real team. And
both already ship a visual workflow editor — so "visually better" is not a market; it is a screenshot.

**The buyers are SaaS product teams** — engineers who integrate an SDK and want a dashboard for the PM. That is the
opposite of our buyer, who is an operator (creator, club secretary, clinic manager) with no developer.

## 2. What we would be competing on (and losing)

- **Feature parity is table stakes:** triggers, delays, branches, digests, preferences, in-app inbox, templates, i18n,
  environments. Novu gives all of it away in open source; Knock gives it at $250.
- **Integration cost is the moat:** switching means ripping an SDK out of a codebase. A better-looking canvas does not
  overcome that.
- **Distribution:** their customers arrive through developer docs, SDKs and GitHub. Ours arrive through verticals.

**Conclusion: do not build a Knock competitor.** Entering that market means selling to engineers, against a $30/mo
open-source anchor, with the one thing we do not have — developer distribution.

## 3. The market that *is* open: automations for the person who runs the business

Nobody sells this to non-technical operators:

| They need | Today they use | Why it fails |
|---|---|---|
| "When an order is paid, email the buyer and text me" | Zapier / Make | not notification-aware: no templates, no per-channel preferences, no inbox, no delivery tracking |
| "Remind members three days before dues are due" | a spreadsheet and a calendar reminder | no record of who was reminded, no fallback channel |
| "If a booking is unconfirmed after an hour, send a second message" | nothing | needs state, delay and branching — i.e. a workflow engine |
| "Show a banner in the app when a release ships" | developer ticket | the operator cannot ship anything themselves |

**Knock and Novu cannot serve this buyer** — their product assumes a developer wiring events. Zapier can, but it has no
notions of channel preferences, templates or an inbox. That gap is exactly where our stack sits: `machines` for state,
`schedules` for delay, `notifications` for channels and preferences, `audiences` for branching, and **json-render for the
builder UI, the message preview and the in-app banner from one JSON**.

## 4. What to build (and what not to)

**Build: a step-list automation builder for operators**, not a node-graph canvas.

```
When  [order paid ▾]
  → Send [email: receipt ▾]
  → Wait [2 days ▾]
  → If [opened? ▾]  --no--> Send [sms: reminder ▾]
  → Add to [audience: repeat buyers ▾]
```

- **Backend:** a `machines` definition generated from the step list (states = steps, transitions = edges, guards =
  conditions), executed by the existing engine; sends via `notifications.notify()`; delays via `schedules`.
- **Frontend:** the step list and every config panel are **json-render specs** — the same renderer as pages and admin
  panels, so a vertical gets the builder for free. Message previews reuse the renderer too.
- **Skip** the freeform canvas, versioning UI, environments and SDK. Those are developer-tool features; our operator needs
  five templates and a working "when X then Y".

**Effort:** 2–3 weeks for the step-list builder + runner on the existing engine; a real canvas would be 4–6 weeks and
serves the wrong buyer.

## 5. What it is worth — three ways to monetise, in order

| Path | Price | Why |
|---|---|---|
| **Included in every vertical** | — | it makes the vertical better than a competitor's static site; it is the "operating layer" promise |
| **Operator add-on** | **$29–$99/mo** per business | cheap enough to be an impulse, priced against Zapier ($20–70), not against Knock ($250) |
| **White-label to agencies** | **$499–$1,500/mo** | they resell "automations" to their clients; the multi-tenant model fits |

**Not a path:** selling it as notification infrastructure to developers at $30–250/mo. That is Novu's and Knock's game,
with open source underneath it.

## 6. Audiences and segmentation are the same engine — and that is the depth

Audiences and workflows are not two features; they are one graph. The repo already has most of it:

| Piece | Where | What it gives |
|---|---|---|
| Audience definitions + versions + rules | `domains/audiences` (`createDefinition`, `createVersion`, `validateVersion`, `activateVersion`) | versioned, validated segments over fields and activity |
| Membership | `membership.ts`, `processActivity` | who is in the segment, recalculated from behaviour |
| Experiences + bindings | `experience-attribution.ts` (`resolveExperience`, `createExperienceDecision`) | **the same segment changes what a visitor sees** |
| Attribution + performance | `attributeTrustedGoal`, `ExperiencePerformanceBinding` | did the segment convert? which variant? |
| Analytics dimensions | `analytics` (`audience_definition_version`, `binding_id`, `decision_id`, `locale`) | every event is attributable to a segment and a decision |
| Flags | `domains/flags` | targeting primitives |

**Three joins turn this into depth — and they are the missing work:**

1. **Audience → recipients.** `POST /notifications/broadcast { audienceKey, channels, template }` → resolve membership →
   enqueue per recipient. *(This is the "broadcast fan-out" gap in [COMMUNICATION-LAYER](COMMUNICATION-LAYER.md).)*
2. **Audience → workflow branch.** an `audience` guard in `machines`, so a step can be "if in segment `repeat-buyers`
   then …" using the same definition, not a copy.
3. **Audience → message variant.** the notification picks the template variant by the same decision the page used, so the
   email and the landing page agree.

**Why this is the product depth nobody else has:** Knock has no notion of what a visitor sees on a page. Optimizely/VWO
have no transactional messages or business workflows. Zapier has no audience model at all. **Segment once — use it for
content, in-app banner, email, SMS, workflow branch and measurement.** That is the difference between a $29 notification
tool and a $99–299 vertical.

**Effort on top of the builder:** ~1–2 weeks for the three joins (broadcast fan-out is already scoped at 3–5 days; the
guard is a day; the variant selector reuses `resolveExperience`).

---

## 7. The test before building

Ask five operators in the chosen vertical: *"What do you do manually today that is 'when X happens, message Y'?"*
If three describe a sequence with a delay or a condition, the step-list builder has a buyer. If they describe one-off
broadcasts, build broadcasts only (already scoped in [COMMUNICATION-LAYER](COMMUNICATION-LAYER.md)) and skip the builder.

---

## Sources

- [Knock pricing](https://knock.app/pricing) — Free 10k messages; Starter **$250/mo**; Enterprise custom; batching,
  preferences, in-app feeds/guides; **per-tenant branding, i18n, audit logs at Enterprise**. Read 2026-11-23.
- [Novu pricing](https://www.novu.co/pricing/) — Free 10k runs; Pro **$30/mo**; Team **$250/mo**; Enterprise custom;
  `<Inbox />`, `<Preferences />`, digest/throttle, HTTP step, open source + self-hosted. Read 2026-11-23.
- Repo: `domains/machines` (versioned definitions, guards, transitions), `domains/schedules`, `domains/notifications`
  (`notify()`, preferences, inbox), `domains/audiences`, json-render specs.
- [COMMUNICATION-LAYER.md](COMMUNICATION-LAYER.md) — the three notification gaps (push, digests, broadcast fan-out).
