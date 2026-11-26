# RFC-FORM-000 — The form-builder program: one base, three feature RFCs, one at a time

**Status:** Draft — program definition. Each RFC below carries its own decisions.
**Implementation status (2026-11-26):**

| RFC | State | Evidence | Left |
|---|---|---|---|
| 001 base | **built and verified** | 1479 tests; 21 live API checks; browser 8/8; `/f/contact` on the tenant domain | one acceptance case blocked by a comms **provider credential** (mail fails `No comms credentials configured`); retention sweep defined but never executed live |
| 002 logic | **not started** | — | `evaluateForm`, visibility re-derivation, steps, computed AST, endings |
| 003 fields/capture/ops | **not started** (honeypot + rate limits landed in 001) | `closeAfter` is stored but **not enforced** | files, payments, signatures, embeds, partial capture, close rules, export presets |
| 004 AI authoring | **not started** | 3 AI targets exist, no `form` target | `generateForm`, validation + retry, diff |

State, deviations and the remaining-work table live in [RFC-FORM-001-BUILD-LOG](RFC-FORM-001-BUILD-LOG.md); the
program-level register is [BUILD-STATUS](../2026-11-26/BUILD-STATUS.md) §3.3.
**Date:** 2026-11-23
**Baseline:** `43d4a6e` — all repo claims were read in source at this commit.
**Predecessors:** [RFC-FORMS-LAYER](RFC-FORMS-LAYER.md) (the commercial/architectural case) ·
[FORM-BUILDER-MARKET-STUDY](FORM-BUILDER-MARKET-STUDY.md) (the feature evidence base) ·
[RFC-COMMS-000](RFC-COMMS-000-PROGRAM.md) (the shape this program copies)

---

## 1. Why this exists, in one page

[RFC-FORMS-LAYER](RFC-FORMS-LAYER.md) answered *should we have forms* (yes) and *what is the model* (a form is content,
a submission is a record). It sized the whole thing at ≈3–4 weeks and named the two risks — the field catalogue and the
builder surface — in one line each. That is a correct RFC and a **bad plan**, for the same reason the first comms RFC
was a bad plan: one document cannot carry a multi-tenanted public write path, a field-type catalogue, a logic engine,
a distribution surface and a consent ledger at once. They have different reviewers, different failure modes, and
different definitions of "done".

The market study makes the point sharper: the category is saturated on *features* and uniform on *pricing* (meter the
responses). A builder that ships the feature list in one release arrives with seventeen half-tested paths and no
answer to "why this instead of Tally, which is free". The answer has to be structural — the submission is a tenant
record that becomes a contact, an audience and a message, with no Zapier in between — and structure is only visible if
the base is trustworthy.

So: **one small base, then three feature RFCs, sequenced by what breaks if it is wrong.**

| # | RFC | Question | Size | Can start |
|---|---|---|---|---|
| 1 | [RFC-FORM-001](RFC-FORM-001-BASE.md) — **The base** | Can an operator author, publish, receive and read a submission, correctly, on their own domain? | ≈17–20 d | now |
| 2 | [RFC-FORM-002](RFC-FORM-002-LOGIC-AND-COMPUTE.md) — **Logic & computation** | Can one form serve many segments — show/hide, steps, computed answers, multiple endings? | ≈9–13 d | after 001 |
| 3 | [RFC-FORM-003](RFC-FORM-003-FIELDS-CAPTURE-OPS.md) — **Fields, capture, distribution, ops** | Can it hold the whole input surface (files, payments, signatures) and get found, filled, measured and governed? | ≈14–20 d | after 001; independent of 002 |
| 4 | [RFC-FORM-004](RFC-FORM-004-AI-AUTHORING.md) — **AI authoring** | Can the operator describe the form and get a reviewable draft? | ≈3–5 d | after 001, alongside 002/003 |

**Total ≈ 45–60 days.** A **narrow slice of ≈9 days** (001 minus CSV/retention polish, plus the embed only) is the
fastest thing that closes the comms loop's input half — see §7.

---

## 2. The seven problems, separated

Each is a different failure with a different owner. This is the actual reason for splitting the program.

| # | Problem | Fails as | Fixed in |
|---|---|---|---|
| 1 | **Truth under edit.** A form changes while responses are arriving; a submission must stay interpretable. | answers silently reinterpreted after an edit | [001](RFC-FORM-001-BASE.md) §3, §5.2 |
| 2 | **One write, many effects, no double-counting.** A public POST must be exactly-once for the visitor, not just for the HTTP request. | duplicate rows, duplicate emails, inflated analytics | [001](RFC-FORM-001-BASE.md) §4–§6 |
| 3 | **Composition instead of a field per vendor.** Twenty field types are contracts, not screenshots. | a parallel design system, unbounded scope | [001](RFC-FORM-001-BASE.md) §7 · [003](RFC-FORM-003-FIELDS-CAPTURE-OPS.md) |
| 4 | **Control flow.** Show/hide, steps, computed values, endings — and the server must agree with the client. | server accepts answers to questions the visitor never saw | [002](RFC-FORM-002-LOGIC-AND-COMPUTE.md) |
| 5 | **Data capture at the edges.** Files, money, signatures, consent, spam, retention. | storage leaks, double payment paths, legal exposure | [003](RFC-FORM-003-FIELDS-CAPTURE-OPS.md) |
| 6 | **Distribution and measurement.** Embeds, domains, prefill, partial capture, drop-off. | a form nobody finds, and no idea where they leave | [003](RFC-FORM-003-FIELDS-CAPTURE-OPS.md) |
| 7 | **Authoring cost.** A blank canvas is the actual barrier for a non-technical operator. | the operator still opens Tally to start | [004](RFC-FORM-004-AI-AUTHORING.md) |

Cross-cutting and therefore fixed **once, in 001**: tenancy, validation, the event contract, idempotency, retention.

---

## 3. What each RFC owns (and what it must not touch)

| RFC | Owns | Must not touch |
|---|---|---|
| 001 | `form` document type; `fields` contract; 13 field blocks; `form_submissions`; `forms.submit`; `forms.submitted`; admin list/editor/submissions; CSV; retention purge | conditional logic, file bytes, money, popups |
| 002 | `visibleIf`, `requiredIf`, step graph, computed values, scoring, piping, endings; server-side agreement | new field types, new storage, new routes |
| 003 | file/upload/payment/signature/matrix fields; captcha; double opt-in; consent ledger join; embed/popup/domain/QR/prefill; partial + resume; close rules; drop-off; quotas | the base write path (extends it, never forks it) |
| 004 | prompt → draft form spec; review-and-publish gate | auto-publish; new runtime |

**The one-choke-point rule** (from COMMS-000, repeated because it is the failure mode of a builder): *every* submission
enters through `forms.submit`, whatever feature produced it. A partial, a resumed form, a payment completion and an
import are all rows in `form_submissions` written by one path. A feature that writes submissions any other way is a
review defect, not an optimization.

---

## 4. The scale target, defined once

Feature RFCs must not restate this; they must fit it.

| Dimension | Today | Target (10× tenant growth) | Why that number |
|---|---|---|---|
| Tenants with forms | 0 | **1,000** | platform target in [RFC-COMMS-000](RFC-COMMS-000-PROGRAM.md) §4 |
| Forms per tenant | — | 25 (median), 500 (max) | forms are cheap; the market's form caps are pricing, not physics |
| Submissions / month | 0 | **5,000,000** (≈170k/day) | a 5k-contact tenant with 3 conversion forms |
| Peak submit rate | 0 | **200/s sustained for 60 s** | a launch/pop-up/ad spike; the shape that breaks naive designs |
| Submit handler p95 | — | **< 250 ms** excluding fan-out | above this, mobile abandonment climbs |
| Submission row size | — | 2–8 KB typical, 5 MB ceiling (files excluded) | JSONB with an operator who writes long answers |
| Bytes / month | 0 | ≈10–40 GB raw submissions | 5M × 2–8 KB — see the cost note below |
| Read latency, admin list | — | p95 < 400 ms at 100k rows/form | the operator's patience |
| CSV export | — | 100k rows in < 30 s, streamed | the first support ticket |
| Retention default | — | 365 days, tenant-overridable | one deletion query must be possible |

**The submission path is O(1) indexed lookups and one insert. No scans, no per-submit audience resolution, no fan-out
in the request.** That sentence is the rule; if a feature RFC needs a scan on the write path, it is redesigning the
base.

**The cost note that matters commercially.** At target volume, raw submissions are roughly **10–40 GB/month**, i.e.
120–480 GB/year before compression (JSONB typically compresses to 20–30 % for form-shaped data). That is a storage line,
not a business line — which is what makes "no per-response pricing" affordable and is the structural advantage over
every vendor in [FORM-BUILDER-MARKET-STUDY](FORM-BUILDER-MARKET-STUDY.md) §2. But it is only affordable with three
things, all owned by 001: a **default retention window**, a **per-tenant byte quota** whose breach is visible before it
is a surprise, and **file uploads priced as storage** rather than as a feature ([003](RFC-FORM-003-FIELDS-CAPTURE-OPS.md)).

---

## 5. Program rules

1. **The operator's pass bar.** If an acceptance case needs `curl` or a JSON editor, the RFC is not done — the same
   rule as [RFC-COMMS-000](RFC-COMMS-000-PROGRAM.md).
2. **One choke point.** Every submission goes through `forms.submit`; every field value is validated against the form
   version the respondent saw. No exceptions, including imports and AI-generated forms.
3. **Publish is a gate, not a save.** A form cannot be published without an identifying field (email or phone) and,
   where any marketing use is implied, a consent block. The gate lives on the server.
4. **The tenant never sees a vendor.** No user-visible "powered by", no third-party domain in a URL the operator
   shares. The form renders on the tenant's origin.
5. **No new credential type, ever.** Public access is `x-publishable-key` + edge-resolved org
   ([PUBLIC-ACCESS-MODEL](../2026-09-07/PUBLIC-ACCESS-MODEL.md)). A feature that wants its own key is wrong.
6. **Deletion is a query.** Any row that contains personal data gets a retention timestamp at write time. "Delete this
   person" must be expressible without a vendor ticket.
7. **Features are additive or they wait.** A feature RFC may add blocks, fields, settings and subscribers. It may not
   fork the form spec shape, the submission table or the submit path.
8. **Meter nothing per response.** Platform pricing is per tenant. If a feature has a real cost (file bytes, outbound
   SMS), it is priced as that cost and named as such.

---

## 6. Dependency graph

Read arrows as **"cannot start before"**, not "must finish before".

```
RFC-FORM-001 (base) ──┬──► RFC-FORM-002 (logic & computation)
                      ├──► RFC-FORM-003 (fields, capture, distribution, ops)
                      └──► RFC-FORM-004 (AI authoring)

RFC-COMMS-001 (contact record) ──► the join: submission → contact → audience → message
                                └─► (does not block 001; blocks only the loop's last mile — 001 §9)
```

- **002 and 003 are independent of each other** and can run in parallel with two engineers after 001 lands.
- **004 depends on 001's `fields` contract only**; it is a generator over a schema that already validates, which is
  why it is small.
- **COMMS-001 is the only external dependency**, and only for the last mile. 001 ships without it on purpose: the base
  is the piece with no external dependency, so it should be the piece that starts.

---

## 7. The accelerated path (if the goal is only to close the loop)

If the next quarter's goal is "a visitor becomes a contact we can message", not "a form-builder product", then the
program collapses to:

| Ship | From | Days |
|---|---|---|
| `form` type + 5 fields (text, email, longText, select, consent) + `FormBlock` | 001 B0–B2 (subset) | ≈5 |
| `form_submissions` + `forms.submit` + honeypot/rate limit | 001 B3–B4 | ≈4 |
| Confirmation + operator `notify()`, `forms.submitted` activity | 001 B5 (subset) | ≈1 |
| Contact upsert | COMMS-001 | external |
| **Total** | | **≈9–10 d** |

That is the smallest thing that closes `page → form → contact → audience → message`, and it is a strict subset of
RFC-FORM-001 — nothing built on this path is thrown away when 002/003/004 start. **But the base's own pass bar is
eight cases, not five**, and the remaining three (CSV, delete/purge, edit-without-corruption) are the ones that turn a
demo into a feature. The accelerated path is a scoping decision, not a shortcut through 001's acceptance.

---

## 8. What we are deliberately not building

| Not building | Why | What the operator gets instead |
|---|---|---|
| A standalone form-builder product sold to other businesses | same rule as comms: we are not selling the layer | it ships inside every vertical |
| A drag-and-drop freeform canvas for form layout | the page editor already positions the form block; a second canvas is a second editor | fields are ordered in a list; the block sits on a page |
| Per-response pricing, seat pricing, workspace pricing | the market's meter is the thing we are removing | tenant plan |
| PDF generation of a submission as a core feature | not a conversion problem | CSV + webhook; PDF by a vertical if it must |
| E-signature as a regulated identity product | vendor-shaped (DocuSign) | field that captures a signature image + audit trail ([003](RFC-FORM-003-FIELDS-CAPTURE-OPS.md)); legal identity stays out |
| A second contact store | two records is how deletion fails | `comms_contacts` ([RFC-COMMS-001](RFC-COMMS-001-FOUNDATION.md)) |
| A workflow/node canvas for form routing | [WORKFLOW-BUILDER](WORKFLOW-BUILDER.md) already argued for a step list on `machines` | submit → event → subscribers; routing is a workflow, not a form feature |

---

## 9. Program acceptance (all four RFCs)

One tenant, one operator, no developer:

1. The operator describes or builds a form with 12+ field types, conditional questions, a calculated total, a file
   upload and a consent checkbox, **publishes** it, and embeds it on their site.
2. A visitor fills it on the tenant's own domain, abandons it at step 2, returns and finishes it.
3. The operator sees the completed submission, the abandoned one, and where visitors drop off.
4. The respondent gets a confirmation; the operator gets a notification; both are in the delivery log.
5. The submission created a contact, put them in an audience, and made them eligible for marketing **only** because
   consent was confirmed.
6. A broadcast to that audience reaches them.
7. A deletion request removes the submission and the contact, and a purge proves it.
8. Nothing in (1)–(7) required a vendor, a Zap, a JSON editor, or a per-response payment.

If all eight hold, the category's meter and its DPA are both gone from the operator's stack. That is the program.

---

## 10. Sources

**Internal:** [RFC-FORMS-LAYER](RFC-FORMS-LAYER.md) · [FORM-BUILDER-MARKET-STUDY](FORM-BUILDER-MARKET-STUDY.md) ·
[RFC-FORM-001](RFC-FORM-001-BASE.md) · [RFC-FORM-002](RFC-FORM-002-LOGIC-AND-COMPUTE.md) ·
[RFC-FORM-003](RFC-FORM-003-FIELDS-CAPTURE-OPS.md) · [RFC-FORM-004](RFC-FORM-004-AI-AUTHORING.md) ·
[RFC-COMMS-000](RFC-COMMS-000-PROGRAM.md) · [RFC-COMMS-001](RFC-COMMS-001-FOUNDATION.md) ·
[WORKFLOW-BUILDER](WORKFLOW-BUILDER.md) · [WHAT-ARE-WE](WHAT-ARE-WE.md) ·
[PUBLIC-ACCESS-MODEL](../2026-09-07/PUBLIC-ACCESS-MODEL.md).
