# Model context and cache: where the agent bill actually goes

**Status:** analysis, 2026-12-05. A 250 k compaction trial was measured, judged not worth the risk at the
gateway's actual rates, and **reverted** — see [Tried and reverted](#tried-and-reverted-250-k-compaction-2026-12-05).
**Scope:** DSH agent sessions run from this workspace against `opengateway` (`deepseek/deepseek-v4.1-flash-eco`).
**Related:** [AGENT-OPERATING-CONTRACT](AGENT-OPERATING-CONTRACT.md) (disk is the memory), [COORDINATOR-CONTINUITY](2026-12-04/COORDINATOR-CONTINUITY.md).

## Change recap

| Change | State |
|---|---|
| This document (measured tables, corrected rates, the reverted trial) | **kept** |
| `scripts/agent-cost-report.mjs` (read-only re-measurement) | **kept** |
| `AGENTS.md` context rules (pointer-not-paste, fork-vs-spawn, progress file) | **kept** — useful regardless of compaction |
| Desktop-profile `compaction-basic` override (250 k) | **reverted** — default ~800 k restored |

## The question

A coordinator ran ~95 subtasks and asked whether prompt caching would make the fan-out cheap, and whether a
new subagent reuses the context earlier agents built. This records what was measured, what is already optimal,
and the one thing that was not.

## What was measured

Every session log under `~/.dsh/sessions/--C-Workspace-noname--` was decoded (DSH v4 logs are concatenated zstd
frames, one record per frame) and the per-call `usage` records were summed:

| Metric | Value |
|---|---|
| Sessions / model calls | 453 / 191,191 |
| Prompt tokens | 60.55 B |
| Served from cache (`cacheReadTokens`) | 59.73 B — **98.7 %** |
| Uncached input | 0.50 B — 0.8 % |
| Cache writes | 0.31 B — 0.5 % |
| Output | 115.9 M |
| Largest single prompt | 819,686 tokens |
| Sessions whose **first** call was fully cold | 222 of 453 |
| First-call cache share | 27.9 % |

Snapshot at 2026-12-05 22:55; the numbers grow while sessions are running.

Reproduce with `node scripts/agent-cost-report.mjs` (see [Repro](#repro)).

**Caching is not the problem.** 98.7 % of prompt traffic is already billed at the cache rate. Nothing in the
harness, the key, or the gateway configuration can improve that materially.

## Why a new subagent does not "reuse your context"

DeepSeek's cache is a **prefix** cache ([docs](https://api-docs.deepseek.com/guides/kv_cache/)): a request hits
only when it fully matches a persisted prefix unit, written at request boundaries and by common-prefix detection,
best-effort, cleared in hours to days. Consequences, all visible in the logs:

- A **spawn** child starts a fresh session. Its prompt differs from the parent's at the task text, so only the
  shared lead-in (system prompt + tool catalog, ~700–1,000 tokens here) can hit. Typical cold child: ~17 k
  uncached first prompt.
- A **fork** child inherits the completed conversation, so its first call is `864 new / 8,704 cached` — a real
  prefix hit.
- Within one session every step is append-only, which is exactly why the 98.7 % figure exists.
- Cache is scoped to account + endpoint + model. Changing model mid-run re-bills the prefix; that is the only
"cache miss charge" that matters here. A miss is billed as normal input — there is no miss penalty, and on
DeepSeek automatic caching there is no write premium.

## Where the money actually is

Calls bucketed by prompt size:

| Context per call | Calls | Prompt tokens | Share |
|---|---|---|---|
| < 50 k | 11,506 (6.0 %) | 0.37 B | 0.6 % |
| 50–100 k | 20,911 (10.9 %) | 1.62 B | 2.7 % |
| 100–200 k | 49,712 (26.0 %) | 7.52 B | 12.4 % |
| 200–500 k | 63,452 (33.2 %) | 21.26 B | 35.1 % |
| > 500 k | 45,572 (23.8 %) | 29.77 B | **49.2 %** |

**84 % of prompt tokens are re-sends of a 200 k+ context**, half of them above 500 k. Two sessions
(`29,171` and `26,982` calls, peaking at 801 k) are **~47 % of all prompt tokens**. Output averaged ~600 tokens
per call: the large context was being *carried*, not *used*.

Cause: both opengateway models declare `contextWindow: 1000000`, and compaction's default trigger is
`floor(min(W × 0.8, W − output − 65,536))` ≈ **800 k**. A session therefore runs from ~150 k to 800 k, compaction
fires at the ceiling, and every step in between re-sends everything.

Bill at the gateway's rate card (promo: input $0.030/M, cached input $0.0006/M, output $0.120/M; list
$0.300 / $0.0060 / $1.20 — cached input is **1/50** of input, not 1/10): **≈ $64.9** at promo rates
(cached $35.9 + uncached $15.0 + output $13.9) and **≈ $648.7** at list. Cache saves **96.4 %** against
no cache, not 88.6 %. The earlier $208 / $1,822 figures were wrong: they priced cache at $0.003/M and
called "all prompt tokens at the promo input rate" a list price.

## Tried and reverted: 250 k compaction (2026-12-05)

The desktop profile was briefly set to `thresholdRatio: 0.25`, `retainTokens: 40000` for both opengateway
models (the block below). It was **reverted the same day**, once the gateway's actual rate card was checked:

```yaml
# what was tried, then removed
- id: compaction-basic
  config:
    thresholdRatio: 0.25
    retainTokens: 40000
```

Why it was reverted:

- Cached input is **$0.0006/M** (promo) or $0.0060/M (list) — **1/50 of input**, not the 1/10 this analysis
  first assumed. Recomputed, the measured history is **≈ $65** at promo and **≈ $649** at list, not $208 / $1,822.
- A 35–45 % prompt-token cut therefore saves **≈ $18–20 at promo** (~27–31 % of ~$65) and **≈ $200 at list**
  (~31 % of ~$649). The remaining bill is dominated by uncached first prompts and output, not cached context.
- Compaction is lossy: it can drop an exact error string, a file path or a rejected approach, and the gates
  cannot detect that — only lane reports and lost decisions can. A ~$20 saving does not justify carrying that
  risk in a workload whose state already lives on disk.
- **The profile is global.** `cordis.patch.yml` is the desktop profile, so the trigger applies to *every*
  project on this machine, including work that legitimately holds one huge file and where 250 k may be too
  aggressive. A global, lossy behaviour change for a ~$20 saving at current rates is not a good trade; a
  per-project or per-agent policy would be the right shape if this is ever revisited.

**Default behaviour (~800 k trigger, no override) is restored**: `cordis.patch.yml` contains no
`compaction-basic` row. If a future change wants compaction, the trigger to re-open this is a **list-price
bill** (or a 10× larger volume), where the same cut is worth ~$200; start at `thresholdRatio: 0.35`, not 0.25.

## What else was considered and not changed

- **Smaller default context everywhere** — rejected. 200–300 k is the sweet spot; below that the summarizer
  replaces working detail the ledger does not carry.
- **Model downgrade** — output is ~$14 of ~$207. Not worth the quality risk.
- **Gateway tuning** — nothing to tune; cache accounting already flows (`cacheReadTokens` is populated).
- **Capping output tokens** — measured output is small and it is the product of the work.
- **Disabling compaction** — the two 29 k-call sessions show what unbounded history costs.

## Operating rules this makes explicit

1. Externalize state before compressing context: `docs/progress/<lane>.md`, resume section last.
2. Pointer, not paste. Pass a path; the child reads the file. 95 children re-reading a 50 k-token spec is 95 × 50 k
   uncached, because identical reads at different prefix positions do not share a cache entry.
3. Fork when the child needs this conversation's reasoning; spawn when it needs a task and files.
4. One coordinator session should not accumulate 29 k calls. Phase the work; hand off between sessions.

## Verification plan

- Monthly (or when the gateway changes its rate card): `node scripts/agent-cost-report.mjs` — it prints the
  current prompt/cache/cost picture so any future change is judged against measured numbers, not the estimate.
- This document is a **closed investigation**: there is no compaction deployment to monitor. Re-open only on
  the trigger above (list-price bill or ~10× volume), and then measure before/after the same way.

## Unverified

- The rate card was read on 2026-12-05 (promo $0.030 in / $0.0006 cached / $0.120 out; list $0.300 / $0.0060 /
  $1.20). Token counts are measured; the dollar figures are arithmetic on those rates, not an invoice — confirm
  against gateway billing if a decision depends on them.
- Whether the two 29 k-call sessions were one intentional 95-subtask audit or a loop. If it was a loop, compaction
  would not have fixed it either — phasing sessions is the fix.

## Repro

`scripts/agent-cost-report.mjs` discovers this workspace's session logs, decodes every zstd frame, folds the
per-call usage records, and prints the tables above plus an estimated bill from optional `--in`, `--cache-read`
and `--out` prices per million tokens. It reads only; it writes nothing.
