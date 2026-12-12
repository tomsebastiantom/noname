#!/usr/bin/env node
import { Command } from "commander";
import { execa } from "execa";

const program = new Command();

program
  .name("noname")
  .description(
    "AI-native, declarative full-stack platform. Describe -> AI generates spec -> spec executes UI, backend, integrations.",
  )
  .version("0.0.1");

program
  .command("init")
  .description("Prepare a checkout: install dependencies and create .env from the example")
  .action(async () => {
    await execa("pnpm", ["install"], { stdio: "inherit" });
    try {
      await execa(
        "node",
        [
          "-e",
          "require('node:fs').copyFileSync('.env.example', '.env', require('node:fs').constants.COPYFILE_EXCL)",
        ],
        {
          stdio: "inherit",
        },
      );
      console.log("Created .env from .env.example");
    } catch {
      console.log(".env already exists; leaving it untouched");
    }
  });

/**
 * Container engine detection — the platform is **engine-agnostic**.
 *
 * Nothing in the application depends on a container engine: services reach Postgres/Redis/etc. over
 * normal network URLs. An engine is only needed to *start the local infrastructure* and to *build
 * images*, and either podman or docker is acceptable.
 *
 * The CLI previously called `docker compose` unconditionally, which fails on a podman-only aggregate.
 * Now it detects what is installed: podman first (the development default), docker as the fallback.
 * Neither is required by the runtime.
 */
async function composeEngine(): Promise<"podman" | "docker"> {
  for (const candidate of ["podman", "docker"] as const) {
    try {
      await execa(candidate, ["--version"]);
      return candidate;
    } catch {
      // try the next engine
    }
  }
  throw new Error("No container engine found — install podman (preferred) or docker");
}

program
  .command("dev")
  .description("Start the development stack (delegates to the workspace own `pnpm dev`)")
  .action(async () => {
    // Infrastructure is a separate, documented step (`pnpm rancher`): starting compose here made one command
    // mean two different things depending on what was already running (CLI2-03).
    await execa("pnpm", ["dev"], { stdio: "inherit" });
  });

program
  .command("status")
  .description("Check API health and container services")
  .action(async () => {
    const port = process.env.PORT || "3000";
    try {
      const res = await fetch(`http://localhost:${port}/health`);
      const body = await res.json();
      console.log(`API (${port}):`, res.ok ? "ok" : "error", body);
    } catch {
      console.log(`API (${port}): unreachable`);
    }
    const engine = await composeEngine();
    try {
      await execa(engine, ["compose", "ps"], { stdio: "inherit" });
    } catch {
      console.log(`${engine} compose: not running or unavailable`);
    }
  });

program
  .command("eval")
  .description("Verify a tenant's storefront: state machine definitions and every published route")
  .option("--tenant <slug>", "tenant slug", process.env.DEMO_STORE_SLUG ?? "yogastore")
  .option("--api-base <url>", "API base URL", process.env.API_BASE ?? "http://localhost:3000")
  .option("--runtime-dir <dir>", "directory holding state machine definition JSON files")
  .option("--max-routes <n>", "cap the number of routes checked", "20")
  .option("--browser-endpoint <ws>", "Playwright server endpoint for tier 2 checks")
  .option("--site <url>", "storefront origin for browser checks")
  .option("--config <file>", "assertion config JSON (levels, assertMatrix)")
  .option("--drafts", "include draft layouts (dev mode only)")
  .option("--no-cache", "ignore and do not write the result cache (gate always does this)")
  .option(
    "--sample <n>",
    "sweep policy: check at most N routes (deterministic, rotating; never in gate mode)",
  )
  .option("--release <id>", "release id for the cache key (env EVAL_RELEASE_ID)")
  .option("--platform-version <v>", "server/platform version for the cache key", "unknown")
  .option("--browser-fleet <v>", "browser fleet version for the cache key", "unknown")
  .option("--mode <mode>", "dev | gate | agent", "dev")
  .option("--json", "structured output")
  .action(async (flags: import("./commands/eval-options").EvalCliFlags) => {
    // Checks live in @noname/eval; this command only applies defaults and prints.
    const { evalCommand } = await import("./commands/eval");
    const { evalOptionsFromFlags } = await import("./commands/eval-options");
    process.exitCode = await evalCommand(evalOptionsFromFlags(flags));
  });

program.parse(process.argv);
