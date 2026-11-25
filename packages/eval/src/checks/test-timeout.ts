/**
 * Timeout allowance for the browser-driven eval checks.
 *
 * Each check drives a simulated browser. In isolation a file takes a few seconds; under the full
 * suite's parallel load the measured file duration is 10-11s, which is one scheduling hiccup away
 * from the 15s global ceiling — and that is what made `pnpm test` fail intermittently with no
 * failing test named.
 *
 * Scoped here rather than raising `testTimeout` globally: a genuine hang in every other test should
 * still be caught at 15s.
 */
import { vi } from "vitest";

vi.setConfig({ testTimeout: 60_000 });
