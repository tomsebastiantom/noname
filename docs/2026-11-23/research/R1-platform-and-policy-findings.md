# R1 — Platform comparisons, app-store policy and the notification layer (read 2026-11-23)

**Method:** direct fetches only (Firecrawl worked for some pages today; others fell back to the local engine). Every row was
read on 2026-11-23. This track exists because the previous week's research (2026-11-20/21) covered builders, BYOC, channels,
localization and launches — but **not** the engagement-tool prices, Apple's template-app policy, Kajabi's app mechanics or
the `noti` codebase. Those were cited inline in strategy docs; they are captured here.

---

## 1. Engagement / notification platforms (price anchors)

| Product | Entry | Paid | Notable inclusions | Source |
|---|---|---|---|---|
| **Knock** | Free: 10k messages | **Starter $250/mo** (50k messages, then $0.005 ea); Enterprise custom | workflows, batching/digests, conditional sending, preferences, in-app feeds **and guides**, non-user recipients, MCP server + CLI; **per-tenant branding, i18n, audit logs only at Enterprise** | [knock.app/pricing](https://knock.app/pricing) |
| **Novu** | Free: 10k runs | **Pro $30/mo** (30k runs); **Team $250/mo** (250k); Enterprise custom | all channels incl. push/chat, delay/digest/throttle, HTTP step, code-first workflows, `<Inbox />` and `<Preferences />` components, data residency (US/EU/SG/UK/AU/JP/KR), **open source + self-hosted at Enterprise** | [novu.co/pricing](https://www.novu.co/pricing/) |
| **Klaviyo** | Free: 250 profiles, 500 emails | **Email $20/mo**, Marketing $25/mo (promo $1), SMS/push add-ons; custom above 150k profiles | campaigns, **flows**, **segmentation**, **A/B testing**, **`Composer` AI**, **`Customer Agent`** (10 resolutions/mo free), helpdesk, reviews | [klaviyo.com/pricing](https://www.klaviyo.com/pricing) |

**What this proves:** segmentation + flows + A/B + an AI agent is a **$20–25/mo** commodity (Klaviyo), and notification
infrastructure is **$30–250/mo** (Novu/Knock). Any positioning built on "agentic email/segmentation" is entering the most
crowded category in SaaS; only scope (site + records + workflows) separates us.

---

## 2. Apple App Store policy — the exact text that governs per-customer apps

Guideline **4.2.6**, verbatim:

> *"Apps created from a commercialized template or app generation service will be rejected unless they are submitted
> directly by the provider of the app's content. These services should not submit apps on behalf of their clients and
> should offer tools that let their clients create customized, innovative apps that provide unique customer experiences.
> Another acceptable option for template providers is to create a single binary to host all client content in an
> aggregated or 'picker' model, for example as a restaurant finder app with separate customized entries or pages for each
> client restaurant, or as an event app with separate entries for each client event."*
> — [App Review Guidelines §4.2.6](https://developer.apple.com/app-store/review/guidelines/)

Corroboration: [GoodBarber's compliance note](https://www.goodbarber.com/help/shop/manage-developer-accounts-apple-google-r97/understand-apple-developer-account-compliance-with-guidelines-4-2-6-and-5-2-1-a323/)
and [TechCrunch on the 2017 revision](https://techcrunch.com/2017/12/20/apple-revises-its-controversial-guidelines-on-template-based-apps/).
Guideline **4.3(a)** separately rejects multiple near-identical apps (white-label/multi-brand) whose differences are a logo
and colours.

**Consequences:** the safe cheap path is a **single binary with a picker** (explicitly allowed). Per-brand apps are allowed
**only if the brand submits under its own developer account** — which is exactly Kajabi's workflow (§3).

---

## 3. Kajabi's branded app — how a real platform does per-customer apps

From Kajabi's own help centre (read 2026-11-23):

- Branded apps are *"white-labeled mobile apps … your very own app(s) on the Apple App Store and Google Play store … zero
  Kajabi branding"*, *"fully built and maintained by Kajabi"* ([FAQs](https://help.kajabi.com/en/articles/17175583-kajabi-branded-app-faqs)).
- The **creator owns the developer account**; the publishing guide tells them to **"grant the Kajabi team admin access to
  the App Store Connect account"** (with the exact name and email to invite), verify reviewer notes, attach the build
  Kajabi produced, and **submit the app themselves**
  ([Publish a Branded App](https://help.kajabi.com/en/articles/17175538-publish-a-branded-app-to-the-apple-app-store)).
- Android goes to a **closed testing track first**
  ([Google Play](https://help.kajabi.com/en/articles/17175541-publish-a-branded-app-to-the-closed-testing-track-in-google-play-store)).
- In-app purchases are auto-created per offer and sent to Apple for approval.
- Price: **$199/mo value, bundled into Pro ($399/mo)**; Community requires the $199 mobile add-on or Pro
  ([branded-app page](https://www.kajabi.com/features/branded-app), [pricing](https://www.kajabi.com/pricing)).

**Why it matters:** per-customer apps are a **service line with a customer-owned account**, not a multi-tenant build problem
— and Kajabi's 4.2.6 compliance is structural, not lucky.

---

## 4. Renderer availability — the technical premise for a mobile app

`@json-render/react-native` exists on npm: **latest 0.23.2**, Apache-2.0, described as "React Native renderer for
@json-render/core. JSON becomes React Native components"
([registry](https://registry.npmjs.org/@json-render/react-native)). The repo pins `@json-render/core|react|react-email|shadcn`
at **0.20** and does **not** install the RN renderer.

**Consequence:** one layout JSON can drive web and native, but a second component catalogue (RN) is the actual work — and
the version gap (0.20 vs 0.23) is a migration to plan.

---

## 5. `noti` — the owner's notification service, assessed against the repo

From [github.com/tomsebastiantom/noti](https://github.com/tomsebastiantom/noti) (read 2026-11-23): Go, DDD, multi-tenant with
**per-tenant databases**, SMS (Twilio), email (SES), **push, voice**, Vault credential storage, SSE, webhooks with retries,
cron scheduler, per-user preferences, templates, workflow engine; 78 commits, last commit **June 2025**.

Repo comparison (verified in `packages/server/src/domains/notifications/`): 6 email adapters, Twilio SMS, delivery records +
retry endpoint, delivery events/webhooks, preferences (email/sms/in_app; transactional/operational/marketing), **in-app inbox**
(`comms_inbox_items`, `GET /inbox`, `POST /inbox/:id/read`, SSE), `notify()` orchestration, per-locale templates, BullMQ
worker with 5 attempts/backoff, `transition-notify`, marketing compliance.

**Gap list:** push (APNs/FCM) + device tokens; digests/batching; broadcast fan-out to audiences. **Not** a gap: inbox,
preferences, SMS, retries — those exist.

---

## 6. Unverified / open

- **Novu's agent features** — the pricing page does not describe an agent; "agentic" is Knock's positioning. Do not claim
  Novu parity or absence without checking their docs.
- **Knock's actual ACV** — only list price ($250/mo) is public; enterprise contracts unknown.
- **Klaviyo's `Customer Agent` scope** — the pricing page counts "resolutions/month" but does not define a resolution.
- **Apple review outcomes for `picker` apps in practice** — the guideline allows it; no fetched case study of a vertical
  platform shipping one.
- **Google Play's tester requirement** — referenced from a developer complaint (Z1), not read from Google's policy page.
- **`noti`'s runtime state** — no tests were run; the assessment is from the README and file layout only.
