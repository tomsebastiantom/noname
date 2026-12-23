// L77 live-smoke evidence wrapper. It loads the owner's root .env without printing secrets and
// runs the agent-eval CLI from this worktree. The worktree itself has no .env.
// Usage: node docs/2026-12-19/L77-live/run-live.mjs --mode=live --case=site-builder.golden,localization.golden --model=openai/openai/gpt-4o-mini --max-output-tokens=256 --max-steps=6 --report=...
import { spawn } from "node:child_process";
import { config } from "dotenv";

const envPath = process.env.AGENT_EVAL_ENV_FILE?.trim() || "C:/Workspace/noname/.env";
config({ path: envPath, override: false });

const args = process.argv.slice(2);
const child = spawn(
  process.execPath,
  [
    "node_modules/tsx/dist/cli.mjs",
    "packages/server/src/composition/agent-eval-cli.ts",
    ...args,
  ],
  { stdio: "inherit", env: process.env },
);
child.on("exit", (code) => process.exit(code ?? 1));
child.on("error", (error) => {
  console.error(`agent-eval wrapper failed: ${error.message}`);
  process.exit(2);
});
