# The next layer — is it mobile? (short answer: yes for both stores, but not first)

**Date:** 2026-11-23 · **Question:** what is the easiest next layer to build — a mobile app for Android and iOS? And is
that what competing with Kajabi requires? · **Checked:** `@json-render/react-native` on npm, Kajabi's branded-app product
page and help centre, Apple's App Store Review Guidelines §4.2.6.

---

## 1. The good news: the mobile app is cheaper than a rewrite

`@json-render/react-native` **exists** — latest **0.23.2**, Apache-2.0, "JSON becomes React Native components"
([npm](https://registry.npmjs.org/@json-render/react-native)). This repo already renders layouts from JSON via
`@json-render/react` + `@json-render/shadcn` (0.20). So a native app is **not** a second product: it is the same layout
JSON with a second component catalogue and an app shell.

**The bad news:** that catalogue is the work. Every component used in web layouts needs an RN counterpart, plus auth on
device, push, deep links, offline states and the stores. It is not a weekend.

## 2. What Kajabi sells, and why the app is not the entry wedge

From Kajabi's branded-app page (read 2026-11-23): the branded app is a **$199/mo value bundled into Pro ($399/mo)** —
"your own branding, layout, design and interface", "custom push notifications". Their comparison table puts Circle at
**Enterprise only** and Skool at **not available**.

Read that correctly: **the branded app is a top-tier checkbox, and the industry prices it like one.** It is not what wins
the $79–149 creator business; it is what stops a $200k+/yr creator from leaving. Kajabi's real bundle is courses + email +
community + funnels + payments + 0% revenue share — five products, not one.

## 3. What is actually easiest, ranked by days and what it unlocks

| Order | Layer | Days | What it unlocks | Why here |
|---|---|---|---|---|
| 1 | **Geo layer** (address, lat/lng, proximity, per-location pages, geo sitemap) | 5–10 | directories, locators, franchise maps, tourism guides | smallest build, unlocks the next two verticals ([GEO-SCAN](../2026-11-21/GEO-SCAN.md)) |
| 2 | **PWA** (manifest, service worker, install prompt, web push) | 3–5 | "works on your phone", home-screen icon, notifications on Android and iOS 16.4+ | 90% of the perceived app value for 10% of the cost; no store, no review |
| 3 | **Migration importer** (Kajabi / Duda / WordPress → our model) | 10–20 | the "we move you in a week" offer | the strongest buying moment in the scan ([PROBLEM-SCAN](../2026-11-21/PROBLEM-SCAN.md)) |
| 4 | **Digital delivery** (files, entitlements, downloads) | 5–10 | selling courses, guides, downloads | creator commerce needs a deliverable, not just a checkout |
| 5 | **Payouts** (Stripe Connect) | 10–15 | "0% fees" that is actually true | without it the promise is a liability |
| 6 | **Recurring billing** (subscriptions) | 10–15 | memberships, tiers, dues | clubs, associations, creators |
| 7 | **Native app, one binary, many tenants** | 20–30 | app presence, push, store listing | after #1–6, and only when someone pays for it |
| 8 | **Branded app per customer** | +onboarding | Kajabi-Pro parity | the customer's own store accounts, our build and admin access — a service line, not a build |

## 4. What I would do

1. **Ship the geo layer** — the cheapest path to the second vertical being cheaper than the first.
2. **Ship the PWA** — claim "installable, push, works offline-ish" without touching an app store.
3. **Ship the migration importer** — the only feature that turns a competitor's customer into a paying one this week.
4. **Defer the native app** until three paying creators ask for it, or one asks and pays. Then build the single binary
   (path A below), not per-brand apps.

## 5. What would change the answer

- **A creator with 50k+ paying students demands an app before signing** → build path A immediately; it is one shell.
- **App-store presence becomes the buying criterion in the niche** (app-based coaching programmes) → price it as a
  Pro add-on and treat the per-brand work as a service line.
- **The PWA cannot do push on the target devices** (older iOS) → the app moves up the list. Verify against the actual
  audience before deciding.

---

## 6. Both platforms — what "an app for Android and iOS" actually means

**One codebase, two stores.** React Native (with `@json-render/react-native`) compiles to both iOS and Android; Expo/EAS
handles the builds, signing and submission. There is no separate "Android app" and "iOS app" to write — but there are two
store listings, two review processes and two push transports (APNs and FCM) to operate.

**What a store-ready v1 costs, concretely:**

| Item | Cost / time |
|---|---|
| Apple Developer Program | **$99/yr** |
| Google Play developer account | **$25 one-time** |
| RN shell + component catalogue (only the components the app needs, ~15–20) | **4–6 weeks** for one developer |
| Auth on device (OIDC PKCE against the existing IdP), API base, deep links | inside that 4–6 weeks |
| Push (APNs + FCM), notification preferences | 1 week |
| Store review | 1–7 days per release; rejections are normal |
| Updates | EAS Update / over-the-air for JS, store release for native changes |

**The part that changes the business: Apple's 15–30%.** Any digital content sold *inside* the iOS app must go through
Apple In-App Purchase (30%, or **15% under the Small Business Program below $1M/yr**); Google Play Billing imposes the
same shape on Android. So an app is excellent for **consumption, community, push and retention**, and expensive for
**selling courses, memberships or downloads** — unless purchases happen on the web and the app only consumes what was
bought. That is a product decision with a margin consequence, not a technical one.

**One app vs an app per customer — Apple's exact words.** Guideline **4.2.6** says:

> *"Apps created from a commercialized template or app generation service will be rejected **unless they are submitted
> directly by the provider of the app's content.** These services should not submit apps on behalf of their clients …
> **Another acceptable option for template providers is to create a single binary to host all client content in an
> aggregated or "picker" model**, for example as a restaurant finder app with separate customized entries or pages for
> each client restaurant, or as an event app with separate entries for each client event."*
> ([App Review Guidelines §4.2.6](https://developer.apple.com/app-store/review/guidelines/); see also
> [GoodBarber's compliance note](https://www.goodbarber.com/help/shop/manage-developer-accounts-apple-google-r97/understand-apple-developer-account-compliance-with-guidelines-4-2-6-and-5-2-1-a323/)
> and [TechCrunch on the 2017 revision](https://techcrunch.com/2017/12/20/apple-revises-its-controversial-guidelines-on-template-based-apps/))

So there are **two allowed paths, and both are workable for us:**

| Path | What it is | What it costs |
|---|---|---|
| **A. One binary, many tenants ("picker")** | our single app, tenants resolved at login or picked from a list | **explicitly acceptable** to Apple; one submission, one review, one certificate, one update cadence — the cheap path, and the one to build first |
| **B. App per brand** | each brand's own app, from our template | **must be submitted by the brand under its own developer account, never by us on their behalf** (4.2.6); a logo-and-colour swap can still be rejected under **4.3(a)**, so each app needs a genuinely distinct experience; $99/yr per brand + a review per app |

**How Kajabi actually does it (verified 2026-11-23).** Kajabi runs **both** paths, which settles the question:

- **Path A — the shared app.** The free "Kajabi" mobile app: members download Kajabi's app and log in to the creator's
  brand. That is exactly the picker/single-binary model 4.2.6 allows.
- **Path B — per-creator branded apps.** A white-labelled app per creator: "your very own app(s) on the Apple App Store
  and Google Play store … zero Kajabi branding", "fully built and maintained by Kajabi"
  ([Branded App FAQs](https://help.kajabi.com/en/articles/17175583-kajabi-branded-app-faqs)). The workflow is the part
  people get wrong: the **creator owns the developer account**, and per Kajabi's publishing guide the creator must
  **"grant the Kajabi team admin access to the App Store Connect account"** (they even specify the name and email to
  add), verify reviewer notes, attach the build file Kajabi produced, and **submit the app themselves**
  ([Publish a Branded App](https://help.kajabi.com/en/articles/17175538-publish-a-branded-app-to-the-apple-app-store)).
  Rejections are triaged by Kajabi's team. On Android the guide-set goes to a **closed testing track first**
  ([Google Play](https://help.kajabi.com/en/articles/17175541-publish-a-branded-app-to-the-closed-testing-track-in-google-play-store)),
  and a new Play developer account still has to clear Google's tester requirement before production.

**What that means for us:** per-customer apps are real and replicable — the customer's account, our admin access, our
build, their submission. The non-code work per brand is: their Apple ($99/yr) and Google ($25) accounts, an admin invite,
screenshots and metadata, reviewer notes, one review cycle (plus Android's closed-testing period), and an update cadence
after. Automated with per-brand config + EAS build profiles, that is a **service line, not a rewrite** — and it is exactly
what Kajabi bundles at Pro / $199–299 per month.

**Recommendation:** build **path A** first (one app, both platforms, tenant picker, purchases on the web). Offer **path B**
as a paid add-on ($199–$299/mo) with the customer owning the developer account — and never submit their app for them,
because 4.2.6 says explicitly not to.

---

## 7. Sources

- [`@json-render/react-native` on npm](https://registry.npmjs.org/@json-render/react-native) — 0.23.2, Apache-2.0, read
  2026-11-23; repo client deps: `@json-render/core`/`react`/`react-email`/`shadcn` 0.20 — no RN renderer installed yet.
- Kajabi branded app: [product page](https://www.kajabi.com/features/branded-app) ($199/mo value inside Pro $399; Circle
  "Enterprise only"; Skool "Not available"), [Branded App FAQs](https://help.kajabi.com/en/articles/17175583-kajabi-branded-app-faqs),
  [Publish a Branded App to the Apple App Store](https://help.kajabi.com/en/articles/17175538-publish-a-branded-app-to-the-apple-app-store),
  [Google Play closed testing](https://help.kajabi.com/en/articles/17175541-publish-a-branded-app-to-the-closed-testing-track-in-google-play-store) — all read 2026-11-23.
- [App Store Review Guidelines §4.2.6](https://developer.apple.com/app-store/review/guidelines/) — quoted verbatim above.
- [GEO-SCAN.md](../2026-11-21/GEO-SCAN.md) · [PROBLEM-SCAN.md](../2026-11-21/PROBLEM-SCAN.md) · [VERTICALS-PLAYBOOK.md](../2026-11-21/VERTICALS-PLAYBOOK.md)
