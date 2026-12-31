# RFC — structured gate results: JUnit, verify wrapper, and lead-service parsing

**Status:** implemented 2026-12-30 on the Noname side (test wrappers, verify wrapper, JUnit parser,
lead-service integration and tests); DSH-plugin rendering of the compact fields belongs to the plugin session.
Complements
[STACK-KEEPER-AND-INTEGRATION-COORDINATOR](STACK-KEEPER-AND-INTEGRATION-COORDINATOR.md),
[REVIEW-POLICY-AND-TEMPLATE](REVIEW-POLICY-AND-TEMPLATE.md),
[AGENT-OPERATING-CONTRACT](../AGENT-OPERATING-CONTRACT.md) and
[RFC-GENERIC-DSH-LEAD-PLUGIN](RFC-GENERIC-DSH-LEAD-PLUGIN.md).

## 1. Problem

A failed gate must tell a session **which step failed and why** — which test file/case failed for tests,
which file/line for lint/format/typecheck/contracts — not merely that `bun run verify` exited non-zero, that
“tests ran”, or that JUnit XML is missing. Text parsing in the DSH plugin is brittle (ANSI, truncation, stack
variants) and makes a generic plugin repo-specific.

## 2. Ownership: what runs where

```
DSH Host plugin (C:\Workspace\agenticos\dsh-lead; generic, one per Host)
  ├─ supervision timer → `lead ensure` (auto-start / restart / reattach)
  ├─ tools (lead_status / lead_request / lead_wait / ...) → CLI calls
  └─ renders compact structured fields; never reads XML or files directly
                     │
                     ▼
Lead service process (C:\Workspace\noname; `bun scripts/lead.mjs serve`)
  ├─ owns queue, stack, host ownership, merge train, gate checkout
  ├─ runs gate steps in the gate checkout `gate.checkout` (default ../noname-gate)
  ├─ captures full stdout/stderr logs and sets JUnit / result-file paths
  └─ parses JUnit + verify summary → compact fields persisted in request state
                     │
                     ▼
Gate test commands (run in the gate checkout as service children)
  ├─ package.json test → scripts/run-gate-tests.mjs (JUnit wrapper)
  ├─ scripts/gate-affected-tests.mjs (+ JUnit wrapper/env)
  ├─ .lead/service.json migration test step → JUnit wrapper
  └─ verify wrapper scripts/gate-verify.mjs (runs the verify chain; result JSON)
```

- **`scripts/dev.mjs` is not part of this path.** It only starts/supervises the stack and writes
  `.dsh/run/dev-stack.log`; it does not run build, verify or tests.
- **The build script is unchanged**; `bun run build` remains a separate wave-profile step.
- **The lead service**, not the plugin, is the long-lived authority process. It is a local Bun process started
  with `bun run lead start` / the plugin's `ensure` timer. It is not a network server; the DSH plugin stays a
  generic protocol client and host linter/supervisor.

## 3. Where artifacts live

All gate artifacts are **host state under the primary Noname checkout**, never in the gate checkout, plugin
repo, or tracked docs:

```
C:\Workspace\noname\.dsh\control\lead\logs\<request-id>\<attempt>\
  <sequence>-<step>.log                 full stdout/stderr (service capture, already implemented)
  <sequence>-<step>.junit.xml           JUnit from the test step
  <sequence>-<step>.gate-result.json    structured verify-wrapper summary
```

The service allocates absolute paths (unique per request, attempt, and step/artifact), creates parent
directories, and passes them as environment variables to the gate child. The gate checkout
(`C:\Workspace\noname-gate`) is reset/cleaned between batches (`git reset --hard origin/main`,
`git clean -fd`), so untracked reports must not be stored there. Absolute paths work from any worktree.

## 4. Test invocation contract

### 4.1 `LEAD_JUNIT_FILE`

Set by the service (absolute, unique, non-empty) for test-bearing steps. The test invocation must:

- when set: create the parent directory and add `--reporter=junit` and
  `--reporter-outfile=<LEAD_JUNIT_FILE>` (one argv item; no shell expansion), writing exactly that path;
- when unset/empty: behave exactly as today — no reporter args, no XML, same stdout/stderr and exit code;
- preserve `cwd`, `--no-env-file`, `--timeout`, `--parallel`, target arguments, environment filtering;
- if multiple Bun test processes run under one step, each must get a distinct XML path (never overwrite one
  shared file). The three current test paths each run one Bun test process per step.

Verified Bun 1.5.0 behaviour: native JUnit reporter requires `--reporter-outfile`, supports
`--reporter-junit-suites=nested|flat`, writes even on failure, keeps exit code, preserves console output, and
`--parallel` still produces one report for the invocation. Each run overwrites its target → unique paths matter.

### 4.2 The three required invocation paths

1. `package.json` `"test"` → `bun scripts/run-gate-tests.mjs --no-env-file test --timeout=30000 --parallel packages`
   (the wrapper adds reporter args when `LEAD_JUNIT_FILE` is set; this is used by `verify`/wave).
2. `scripts/gate-affected-tests.mjs` — adds the reporter args to its Bun child when the env var is set; when
   it selects no tests (docs-only diff), it writes a **valid empty JUnit report**
   (`tests="0" failures="0" skipped="0" assertions="0"`) to `LEAD_JUNIT_FILE` so “no affected tests” is explicit
   evidence, not a missing report.
3. `.lead/service.json` merge-profile migration test step → the same `run-gate-tests.mjs` wrapper.

A shared helper (`scripts/gate-test-runner.mjs`, used by both wrappers) contains the reporter-arg insertion
and empty-report writer. Test wrappers do not choose the path and never add reporter args when unset.

## 5. Verify wrapper

`scripts/gate-verify.mjs` is the **single canonical verify chain**; `package.json` `"verify"` points at it so
human runs and the wave gate use the same code. It executes, in fail-fast order (cheap first, expensive test
last), stopping at the first non-zero step:

1. `bun run check:contracts`
2. `bun run lint`
3. `bun run format:check`
4. `bun run typecheck`
5. `bun run test` — package test wrapper, which sees `LEAD_JUNIT_FILE` from the service

It streams child stdout/stderr unchanged and returns the first failing exit code. Without gate environment
variables it behaves like the old verify (no files, same exit); `build` stays the next wave-profile step.

### 5.1 `LEAD_GATE_RESULT_FILE`

Set by the service (absolute, unique, non-empty) for the verify step. The wrapper creates parent directories
and atomically writes protocol-1 JSON:

```json
{
  "protocol": 1,
  "steps": [
    { "name": "contracts", "exitCode": 0, "durationMs": 1200 },
    { "name": "lint", "exitCode": 1, "durationMs": 3400 }
  ],
  "failedStep": "lint",
  "failedExitCode": 1,
  "diagnostics": ["packages/client/src/foo.tsx: ...", "..."],
  "junitFile": "C:/Workspace/noname/.dsh/control/lead/logs/<request>/<attempt>/05-test.junit.xml"
}
```

- The wrapper captures each child's output as well as streaming it, and puts compact diagnostic lines for the
  failed non-test step into `diagnostics` (file/line/error lines; capped). Full logs remain the service's.
- On test failure, `failedStep: "test"`; the service reads the JUnit XML at `LEAD_JUNIT_FILE` for failed
  test names/totals. On lint/format/typecheck/contracts failure there is no XML — that is expected, not an
  error, and the failure is attributed to the named step with diagnostics.
- Stop at the first failure (same short-circuit as `&&`; do not run build after a verify failure). `--bail` in
  Bun test is **not** default: let the test step finish so JUnit lists all failed tests in that run.

## 6. Lead-service behavior

`.lead/service.json` gate-profile steps that produce reports carry `junit: true` (test steps) and/or
`gateResult: true` (verify wrapper). The service:

- sets `LEAD_JUNIT_FILE` / `LEAD_GATE_RESULT_FILE` in the child environment for those steps only;
- keeps full stdout/stderr in the per-request/attempt `.log` file with start/end markers and exit code;
- reads JUnit XML into `{ status: "parsed" | "missing" | "invalid", file, totals, failedTests, error? }`;
- reads the verify summary JSON into `{ status, failedStep, failedExitCode, diagnostics, steps }`;
- stores compact fields in the gate step result, the request journal/result and status for the plugin:
  `failedStep`, `failedTests` (unique key = file + suite/describe + testcase name), `totals`,
  `diagnostics`, `logFile`, `junitFile`, `gateResultFile`, `junitAvailable`;
- never treats missing/invalid XML as an exception or a pass. Status is a typed outcome; a JUnit-required
  step that exits 0 with missing/invalid XML **fails/unverified** unless it is the explicit empty report;
  a failing step with missing XML stays failed with the console log and a clear `junit: missing/invalid`
  annotation.

### 6.1 Outcome table

| Step / exit | Report | Outcome |
|---|---|---|
| non-test step, any exit | no report expected | pass / fail by exit code and log |
| test step, exit 0 | valid JUnit (parsed) | pass with totals |
| test step, exit != 0 | valid JUnit | fail with `failedTests` + totals + log path |
| test step, exit != 0 | missing / invalid | fail; structured tests unavailable; `diagnostics` = log/excerpt + log path |
| test step, exit 0 | missing / invalid | fail/unverified (“required JUnit report missing”) |
| test step, timeout/killed | missing / partial | fail; log kept; structured unavailable |
| affected-tests, no targets selected | valid empty JUnit | pass with totals 0 / “no affected tests” |

No swallowed errors: an invalid XML parse is recorded with its error and the gate does not pass.

## 7. Plugin contract

The DSH plugin receives only compact fields via the service protocol; it must not read the XML file, parse
text output, or duplicate report paths. It renders:

- `failedStep` and profile/request id;
- `failedTests` list (file/suite/name/message) when JUnit was parsed;
- `diagnostics` for non-test step failures;
- full-log path (and JUnit path for evidence) so the session can inspect;
- when structured data is unavailable: explicit “gate failed at step X; structured test report missing/invalid;
  see log”.

`lead_status` / `lead_wait` errors and completion notifications use the same fields. The earlier plugin
text-parser prototype was removed; parsing belongs exclusively to the lead service.

Service-side shape available to the plugin on `request.result`:
`failedStep`, `failedTests` (`[{ file, suite, name, message }]`), `totals`
(`{ tests, failures, skipped, assertions, timeMs }`), `diagnostics` (string list for non-test failures),
`junitAvailable`, `junit` / `gateReport` (typed `parsed|missing|invalid` plus their file), `logFile`,
`junitFile`, `gateResultFile`, `missingReport`, and the per-step `gateResults` array. `request.journal`
carries the same compact fields plus `lastLogFile` / `logFiles`.

## 8. Alternatives considered

- **Plugin reads JUnit / parses text logs:** rejected — breaks the generic thin plugin, needs local-file access
  and per-repo formats, duplicates parsing; plugin only displays protocol fields.
- **Keep `bun run verify` as one opaque step and parse its log in the service:** rejected — cannot reliably
  attribute the failing sub-step or compact file/line diagnostics; JUnit only covers the test step.
- **Split verify into separate `.lead/service.json` steps:** workable, but duplicates the verify chain in
  service config and risks drift. The verify wrapper keeps the chain in the repo and emits step-level
  attribution itself; `package.json verify` and the wave gate then run the same code.
- **Put JUnit in the gate checkout / plugin repo:** rejected — the gate checkout is reset/cleaned between
  batches, the plugin must stay generic, and artifacts are per-run host state.
- **Test-first ordering:** rejected — tests are the most expensive step; cheap static checks run first and the
  gate stops at the first failing step.
- **Run all verify steps after a failure:** rejected as default — `&&` semantics/fail-fast; a `--keep-going`
  option can exist for manual diagnosis only.

## 9. Implementation and tests

Implemented in Noname:

- `scripts/gate-test-runner.mjs` helper + `scripts/run-gate-tests.mjs` wrapper; `package.json` `test` and the
  `.lead/service.json` migration step use the wrapper; `scripts/gate-affected-tests.mjs` uses the helper and
  writes a valid empty report when no tests are selected.
- `scripts/gate-verify.mjs` is the canonical `package.json verify` runner (contracts → lint → format →
  typecheck → test, fail-fast); it writes the protocol-1 step summary at `LEAD_GATE_RESULT_FILE` when set.
- `scripts/junit-report.mjs` parses Bun JUnit XML (totals, nested suites, failed file/suite/name/message,
  skipped, entities, malformed/unclosed/empty invalid, missing file) with focused tests.
- `scripts/lead.mjs`: step metadata `junit` / `gateResult`; per-request/attempt artifact allocation under
  `.dsh/control/lead/logs/<request>/<attempt>/artifact-NN-<step>.{junit.xml,result.json}`; child env
  `LEAD_JUNIT_FILE` / `LEAD_GATE_RESULT_FILE`; full log capture; JUnit + verify-summary parsing; compact
  fields in `gateResults`, `request.result`, `request.journal`; missing/invalid report handling (exit 0 with a
  required report missing fails closed); verify-wrapper step attribution (`verify → lint`, diagnostics);
  merge-train outcomes carry `failedTests`/diagnostics.
- Tests cover env-unset/enabled wrapper behavior, exact XML path with spaces, pass/fail exit codes, empty
  affected report, verify step attribution on lint/test failure, parser invalid/missing, service JUnit
  pass/fail/missing/verify-result handling, and all prior service/walk/merge-train tests.

Deferred to the plugin session: render compact fields in `lead_wait` errors and completion notifications
(no XML/text parsing). Design docs updated: this RFC, `STACK-KEEPER-AND-INTEGRATION-COORDINATOR.md`,
`RFC-GENERIC-DSH-LEAD-PLUGIN.md`, progress ledger.

## 10. Non-goals

- No change to `scripts/dev.mjs` (stack supervisor only).
- No change to the build script.
- No plugin-side XML parsing or text parsing, no plugin-local copies of reports.
- No JUnit artifacts in tracked docs or the gate checkout.
- No per-merge full `bun run verify`: the merge profile remains the step-level merge gate; wave verify remains
  full verify + separate build.
