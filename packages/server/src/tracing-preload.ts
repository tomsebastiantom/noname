/**
 * Tracing preload (SRV-C-09).
 *
 * ESM evaluates every import before the first statement of a module body, so calling `startTracing()` inside `index.ts` ran *after*
 * `@hono/node-server`, `pg`, `ioredis` and the AWS SDK had already been loaded — and OpenTelemetry patches at load time, so those modules
 * (and everything `createApp()` then built) escaped instrumentation. The missing spans were exactly the startup and first-burst ones.
 *
 * Importing this module first fixes the order deterministically: module evaluation follows import order, so tracing installs before the
 * instrumented packages are imported. `startTracing()` is idempotent and fails open, so a second call (or a `--import` preload) is harmless.
 */
import { startTracing } from "./tracing";

startTracing();
