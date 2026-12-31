# Structured gate results (JUnit + verify wrapper)

## Test side

- `LEAD_JUNIT_FILE` is an absolute, unique path set by the lead service for a test-bearing gate step. Test wrappers
  add Bun's native reporter only when it is set: `--reporter=junit --reporter-outfile=<path>`; create the parent
  directory; use the exact path. When unset/empty, arguments/stdout/stderr/exit code are unchanged and no XML is
  written.
- Current wrappers: `scripts/run-gate-tests.mjs` (used by `package.json test` and the migration test step),
  `scripts/gate-affected-tests.mjs` (also writes a valid empty JUnit report when no tests are selected). Bun 1.5
  native JUnit reporter is the only structured source; do not parse console text.
- A test step that runs multiple Bun test processes must give each a distinct XML path (never share one).

## Verify wrapper

- `scripts/gate-verify.mjs` is the canonical `bun run verify` chain (contracts → lint → format → typecheck → test,
  fail-fast; build is the next wave-profile step). It streams child output, returns the first failing exit code, and
  writes protocol-1 JSON to `LEAD_GATE_RESULT_FILE` when set: `steps[]`, `failedStep`, `failedExitCode`,
  `diagnostics` (compact lines for non-test failure), `junitFile`.
- `LEAD_GATE_RESULT_FILE` is absolute and unique; unset means no file (same behavior). Parent directories are
  created; writes are atomic.

## Artifacts

Host state under the primary checkout, never the gate checkout or plugin repo:

```
.dsh/control/lead/logs/<request-id>/<attempt>/
  <sequence>-<step>.log                 full stdout/stderr
  artifact-NN-<step>.junit.xml          JUnit report
  artifact-NN-<step>.result.json        verify-wrapper summary
```

The service allocates paths; the gate checkout (`gate.checkout`, e.g. `../noname-gate`) is reset/cleaned between
batches, so reports must not live there.

## Reading failures

`request.result` on a failed gate/merge/`wave_gate` carries compact fields:

- `failedStep` (actual failed step, e.g. `lint`, `test`, or `verify → lint`), `failedTests` as
  `[{ file, suite, name, message }]` (deduped by file+suite+name), `totals`
  `{ tests, failures, skipped, assertions, timeMs }`, `diagnostics` (non-test lines), `junitAvailable`,
  `junit` / `gateReport` (`parsed | missing | invalid` + file), `logFile`, `junitFile`, `gateResultFile`,
  `missingReport`, and per-step `gateResults[]` (each with its own `junit`, `logFile`, etc.).
- Decision: exit code decides pass/fail. Missing/invalid report on a failed step stays a failure with the console
  log path; a JUnit-required step that exits 0 with missing/invalid XML fails/unverified unless it is the explicit
  valid empty report (`no affected tests`). No missing-XML exception reaches the session as a crash.
- Plugin displays only these compact fields in notifications/`lead_wait` errors; it never reads XML/text logs.
  Full logs/JUnit are paths a session opens only on demand.
