# Z1 — Launch & Complaint Scan (2026-11)

Scan of what people actually launched and pay for, as of **2026-11-21**. Goal: find problems a
small platform team could solve. All quotes verbatim; all links primary.

## Access notes (read this before trusting gaps)

| Source | Status | Consequence |
|---|---|---|
| news.ycombinator.com/show (+ `?p=2`) | OK | Primary launch corpus; 60 items with points/comments |
| hn.algolia.com API (`tags=story`/`comment`) | OK | Exact ISO dates + objectIDs; best-cited source here |
| indiehackers.com (+ 1 post) | OK | Traction/pricing claims, mostly founder-reported |
| trynotched.com, github.com/simpsoka/zigzag | OK | Real list prices |
| producthunt.com/leaderboard/{daily,monthly} | **BLOCKED** | Cloudflare "Performing security verification" via r.jina.ai; no PH data in this report |
| reddit.com/r/smallbusiness/top | **403 Forbidden** | "You've been blocked by network security"; no Reddit data |
| kickstarter.com/discover?sort=most_funded | **JS-only** | Jina returned nav chrome only, zero project cards; no KS data |

Firecrawl was 429 for every call (keyless tier), so all fetches fell back to direct/jina. PH, Reddit
and Kickstarter are therefore **gaps, not zeros**.

---

## (a) Launches table — 20 concrete products, no AI wrappers

Points = HN points at scan time. "Price shown" is what the page/link actually displayed.

| # | Product | What it does | Who pays | Price shown | Signal / date |
|---|---|---|---|---|---|
| 1 | [ZigZag](https://github.com/simpsoka/zigzag) · [zigzag.diy](https://zigzag.diy/) | Visual embroidery editor; SVG→stitch, exports PES/DST/EXP/JEF/VP3, Bluetooth to Brother Skitch | Home embroiderers escaping a machine-maker subscription | **Free, open source** | 743 pts, 260 comments · [HN 50470488](https://news.ycombinator.com/item?id=50470488) · ~2026-11-12 |
| 2 | [Notched](https://trynotched.com/) | Menu-bar notch filter for all Mac audio + 21 soundscapes; tinnitus/misophonia listening comfort | Mac users with hearing annoyance; Apple-Silicon only | **$12 once** (launch, → $29); free 1 hr/day; phone app free | 219 pts, 134 comments · [HN 50541568](https://news.ycombinator.com/item?id=50541568) · 2026-11-20 |
| 3 | [ExitPath](https://exitpath-ruddy.vercel.app/) | Open-source migration paths out of Slack, Notion, Microsoft 365 | IT/ops teams mid-migration; consultants | Free (OSS) | 251 pts, 94 comments · [HN 50547980](https://news.ycombinator.com/item?id=50547980) · ~2026-11-18 |
| 4 | [Fazor](https://kalkansoftware.com/fazor/) | 11 offline electrical calculators (cable size, voltage drop, breaker/RCD, IEC+NEC) for electricians | Electricians on job sites | **$2.99 one-time** unlock; 5 calcs free w/ banner ad | 46 upvotes, 186 comments · [IH post](https://www.indiehackers.com/post/i-shipped-an-android-app-for-electricians-what-google-plays-12-tester-rule-was-actually-like-uYA5QFOKmnCfrXGDWQew) · 2026-11-18 |
| 5 | [Voyager 1 teardown](https://rshekhar.com/voyager/) | Interactive teardown of Voyager 1 down to a single memory chip | Hobbyist/edu readers; no monetization shown | Free | 238 pts, 60 comments · [HN 50548161](https://news.ycombinator.com/item?id=50548161) |
| 6 | [Cornhole News](https://cornholenews.news/) | HN-clone regional news site for the US Midwest | Local readers/ads | Free | 237 pts, 121 comments · [HN 50561515](https://news.ycombinator.com/item?id=50561515) |
| 7 | [Alloy CSS](https://alloyhtml.com/example.html) | Dialog/menu/tab components that work with JavaScript off | Frontend devs with a11y/no-JS constraints | Free | 211 pts, 40 comments · [HN 50532385](https://news.ycombinator.com/item?id=50532385) |
| 8 | [Terminactory](https://gitlab.com/snipedbywifi/terminactory) | Terminal-native idle factory game (Rust + ratatui) | Hobbyist gamers | Free | 174 pts, 44 comments · [HN 50497132](https://news.ycombinator.com/item?id=50497132) |
| 9 | [Type Fighter 2](https://typefighter2.com/) | Typing game / trainer sequel | Casual typists | Free | 148 pts, 72 comments · [HN 50544821](https://news.ycombinator.com/item?id=50544821) |
| 10 | [Hippomaps](https://hippomaps.ch/) | Deterministic natural-language ("NL") search over OpenStreetMap data | Map/GIS tinkerers; potential API buyers | Free | 136 pts, 44 comments · [HN 50561199](https://news.ycombinator.com/item?id=50561199) |
| 11 | [Zero C#](https://onurgumus.github.io/zero-csharp/index.html) | C# with no runtime and no GC | Compiler/runtime hobbyists | Free | 134 pts, 100 comments · [HN 50590279](https://news.ycombinator.com/item?id=50590279) |
| 12 | [Foolscap](https://foolscap.works/) | Writing app that reads your book and *never* writes for you | Novelists who reject AI drafting | Not shown on linked page | 126 pts, 94 comments · [HN 50559749](https://news.ycombinator.com/item?id=50559749) |
| 13 | [Tamserve](https://github.com/aryamandarda/tamserve) | Open-source real-time object tracking for live video feeds | Devs building video analytics | Free (OSS) | 123 pts, 17 comments · [HN 50523377](https://news.ycombinator.com/item?id=50523377) |
| 14 | [Zigzag (browser)](https://github.com/ZigaoWang/zigzag) | Native Mac browser for people leaving Arc | Arc refugees | Free | 123 pts, 76 comments · [HN 50496787](https://news.ycombinator.com/item?id=50496787) |
| 15 | [OpenComputer](https://github.com/diggerhq/opencomputer) | Open-source alternative to Devin (agent runs in a VM) | Teams wanting self-hosted coding agents | Free (OSS) | 118 pts, 36 comments · [HN 50581403](https://news.ycombinator.com/item?id=50581403) |
| 16 | [Yarn word-timestamp API](https://quebec.yarn.so/) | API returning per-word speech timestamps, 75% within 20 ms | Devs doing captions/audio sync | API, price not on landing | 81 pts, 11 comments · [HN 50532515](https://news.ycombinator.com/item?id=50532515) |
| 17 | [Unref](https://github.com/Apakottur/unref) | Python dead-code finder built on Ruff's parser | Python teams on CI | Free (OSS) | 63 pts, 18 comments · [HN 50517410](https://news.ycombinator.com/item?id=50517410) |
| 18 | [TabTool](https://www.indiehackers.com/product/tabtool) | Free MIT CSV editor for Mac + iPhone | Data-adjacent Mac users | Free (MIT) | 10 upvotes, 44 comments · 2026-11-2x |
| 19 | [Professor Euler](https://euler.dawei7.com/) | Offline math desk: 300-function CAS + workbooks | Students/engineers offline | Not shown | 18 pts · [HN 50537626](https://news.ycombinator.com/item?id=50537626) |
| 20 | [Pstview](https://github.com/publicarray/pstview) | Read-only PST/OST viewer (Outlook archives) | IT/legal/e-discovery doing mailbox triage | Free (OSS) | 3 pts · [HN 50584843](https://news.ycombinator.com/item?id=50584843) |

Thinner signal, same window (all 2–5 pts): [AbcTab](https://solocraft.app/abctab) ⌘-Tab switcher w/o
screen recording (50585000), [ILoveNotch 2.0](https://github.com/niyamvora/ILoveNotch) notch teleprompter
(50588088), [MuGlobe](https://muglobe.com/) music-by-place globe (50585574), [Katamaran](https://katamaran.rs/)
Docker for Apple Silicon (50581862), [PocketTransfer](https://pockettransfer.app/) iPhone→PC (50587486).

### Clear "software for a small niche" businesses (with pricing + traction)

1. **Fazor** — electrical calculators for electricians. $2.99 one-time, 5 free with ad. Traction
   signal is *attention, not revenue*: 46 upvotes / 186 comments, and the founder explicitly says
   "Launched this week, so there is nothing worth reporting yet." 397 unit tests, 98.5% line coverage.
2. **Notched** — tinnitus notch filter for Mac. $12 one-time launch price (list $29), free phone app
   as the funnel, 3-Mac license, 30-day refund, Polar checkout. 219 pts / 134 comments on HN.
3. **ZigZag** — embroidery digitizing. Free OSS, but 743 pts / 260 comments makes it the single
   strongest demand signal in the corpus; it exists *because* a $300 machine came with a subscription.
4. **TabTool** — CSV editor for Mac/iPhone, MIT-licensed. Founder's own framing: "Distribution is the
   hard part." 10 upvotes / 44 comments.
5. **Vaultaire** — cited on IH as built in three weeks, "grew it to $40K/month" (89 upvotes). The only
   hard MRR-scale number found, and it is second-hand journalism, not a self-reported dashboard.

## (b) Recurring complaints / "I wish there was X" — verbatim

Demand-side (someone wanting a product they'd use):

1. "I wish there was a way to have at least a small number of projects private with OnShape's free
   plan. With everything public I can't use existing models I have the right to use, but not to
   re-publish, that's very limiting. Their cheapest paid plan is way more than I could justify for
   occasional non-commercial hobbyist modelling." — [HN 50569388](https://news.ycombinator.com/item?id=50569388), 2026-11-20
2. "I wish there was a provider agnostic way to build and view mini apps anywhere (desktop *and*
   mobile)." — [HN 50518655](https://news.ycombinator.com/item?id=50518655), 2026-11-16
3. "I wish there was more informative data to guide users on the appropriate behavior, but I suspect
   folks will continue mindlessly clearing the key and going about their day given the depth of
   investigation needed to take it seriously." (SSH host-key change) — [HN 50549240](https://news.ycombinator.com/item?id=50549240), 2026-11-18
4. "My $300 embroidery machine needed a subscription, so I built my own app." — Show HN title, 743 pts
   — [HN 50470488](https://news.ycombinator.com/item?id=50470488)
5. "Is there something where I can host an online course, also have live classes and perhaps add on
   features like a community for students, assignments, etc? The only options I am seeing are things
   like Kajabi and Teachable which are very restrictive in their feature set, and not customizable."
   — [Ask HN 29275470](https://news.ycombinator.com/item?id=29275470), 2021-11-19
6. "Is this just not an itch anyone has wanted to scratch in the last 25 years?" (no performant
   remote desktop for Mac/Linux) — [Ask HN 32526108](https://news.ycombinator.com/item?id=32526108), 2022-08-19, 198 pts
7. "how is it that no one has built something better? The market is huge, and the Natural Language
   Processing of 'OK Google' and Siri are quite refined at this point." — Dragon/voice control of a PC,
   "a creaky dumpster fire built on archaic code", "There is no viable alternative on the market"
   — [Ask HN 30117383](https://news.ycombinator.com/item?id=30117383), 2022-01-28
8. "I wish there was a 'brick its wifi' AI-box. You setup the box, you select the target, it worms
   itself in, finds the wifi driver and bricks it." — [HN 50578616](https://news.ycombinator.com/item?id=50578616), 2026-11-20

Builder/operator-side (recurring, and the more actionable set):

9. "New personal developer accounts must run a closed test with at least 12 testers opted in for 14
   continuous days before they can apply for production access." — Fazor post, 2026-11-18
10. "six days in, 3 of 12 testers opted in, and the 14-day clock has not started." — IH comment, same post
11. "When we launched our first app we gave out 146 Play promo codes and none were redeemed. The link
    we shared opened the Play home page on the web instead of the redeem screen, and nobody told us."
    — IH comment, Danorie Studio, 2026-11-22
12. "Distribution is the hard part." — TabTool launch post title, Indie Hackers

Pattern read: complaints cluster into (i) **subscription resentment on owned hardware** (embroidery,
CAD, hearing), (ii) **escape/migration from incumbent SaaS** (ExitPath, Notion/Slack/M365), (iii)
**one-off professional calculators for trades** (electricians), and (iv) **store/distribution friction**
(Play's 12-tester gate, dead promo codes) — a workflow problem, not an app problem.

---

## (c) Price points actually observed

**One-time purchase (dominant in the small-niche launches):**

| Product | Price | Notes |
|---|---|---|
| Fazor (electricians) | **$2.99** one-time | 5 of 11 calculators free with banner ad; unlock removes ads |
| Notched (Mac audio) | **$12** one-time, launch | List $29 after launch; 3 Macs per key; 30-day refund |
| Vaultaire (IH case study) | n/a | Reported **$40K/month**, built in 3 weeks (second-hand) |
| Marc Lou hackathon leader | ~**$1,850** revenue | Top entrant on a $100K hackathon board, day 2 |

**Free / open source as the price (the majority of this corpus):** ZigZag, ExitPath, Alloy CSS,
Tamserve, OpenComputer, Unref, Pstview, TabTool (MIT), Katamaran, AbcTab. Free is used as
distribution; monetization is unproven or absent in every one of these.

**Subscription:** visible mostly as the thing people are *fleeing*, not buying — the embroidery
machine's bundled subscription, OnShape's paid tier ("way more than I could justify"), Kajabi/Teachable.
Only one subscription-shaped offer appeared in the launches: the word-timestamp API (per-call, price
unpublished). Ops anchor: one founder cut AWS from **$7,800 to $68/month** by self-hosting (IH, 18 up).

Read: at this end of the market the winning shape is **cheap one-time unlock ($3–$29) for a
single-profession tool**, or **free OSS for goodwill**, with subscription reserved for ongoing-cost
infrastructure (APIs, hosted compute). Nobody in the scan advertised a $49/mo B2B SaaS.

---

## (d) Unverified

- **Product Hunt is entirely missing.** Both leaderboards returned Cloudflare challenge pages. No PH
  upvote counts, no PH pricing, no PH launch dates in this report. Do not treat this table as a
  market-wide launch ranking.
- **Reddit r/smallbusiness is missing** (403). The best source for *actual small-business software
  spend* is absent; every "who pays" claim here is inferred from the landing page, not from buyer
  testimony.
- **Kickstarter is missing** (JS-only render). No backer counts, no pledge totals, no "most funded"
  data. Claims about hardware crowdfunding would be fabricated.
- **Revenue claims are founder- or journalist-reported**, not dashboard-verified: Vaultaire $40K/mo,
  the $1,850 hackathon leader, "$100K hackathon". Fazor's founder explicitly declines to report numbers.
- **"Not an AI wrapper" is my classification.** Borderline: Dettato (trained audio-to-MIDI model — a
  model, not a wrapper, but ML), OpenComputer (self-hosted coding agents), ClawVet (AI-agent security).
  Mastra Factory and Pencil were excluded. Readers could move 2–3 rows.
- **Points ≠ revenue, and price is often unpublished.** HN points are developer attention; a 743-point
  Show HN may have zero paying customers. Only Notched and Fazor publish a price. No price was visible
  for Foolscap, Professor Euler, Yarn's API or ExitPath — marked "not shown" rather than guessed.
- **Algolia recency filter** was `created_at_i > 1750000000` (≈2025-06). Older Ask HN quotes (#5, #6,
  #7) are included deliberately as durable patterns and dated inline — they are not 2026.
