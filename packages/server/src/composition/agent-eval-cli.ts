#!/usr/bin/env tsx
/**
 * Agent-eval CLI entry point (composition root role): loads `.env`, injects the live runtime
 * composition (Postgres + Vault) and maps uncaught failures onto the CLI's exit-2 contract.
 *
 * Domain logic lives in `domains/agent-eval/cli.ts` and never imports this file, the composition
 * root, the database handle or env-loading code (review round 2 P2-J).
 */
import "../load-env";
import { runAgentEvalCli } from "../domains/agent-eval/cli";
import { DomainError } from "../kernel/errors/domain-error";
import { createLiveEvalRuntime } from "./agent-eval-live";

runAgentEvalCli(process.argv.slice(2), { createLiveEvalRuntime })
  .then((code) => process.exit(code))
  .catch((cause: unknown) => {
    const message = cause instanceof Error ? cause.message : String(cause);
    if (cause instanceof DomainError && cause.code === "AGENT_EVAL_LIVE_UNAVAILABLE") {
      console.error(`agent-eval: ${message}`);
      process.exit(2);
    }
    console.error(`agent-eval: cannot run: ${message}`);
    process.exit(2);
  });
