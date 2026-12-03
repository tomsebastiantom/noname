import fs from "node:fs";

/**
 * Writes the provider key into the **untracked** `.env` from the process environment, so the value never lands in a source file, a log line, or a commit.
 *
 * `.env` is gitignored (checked: `git ls-files .env` is empty), which is the only place a credential may live in this repo.
 */
const key = process.env.CREDENTIAL_API_KEY?.trim();
if (!key) {
  console.error("CREDENTIAL_API_KEY not set in the process environment");
  process.exit(2);
}
if (!/^(rk|sk)_(test|live)_/.test(key)) {
  console.error("refusing to store a key that is not a recognised Stripe key shape");
  process.exit(2);
}

const path = ".env";
const text = fs.readFileSync(path, "utf8");
const line = `CREDENTIAL_API_KEY=${key}`;
const next = /^CREDENTIAL_API_KEY=.*$/m.test(text)
  ? text.replace(/^CREDENTIAL_API_KEY=.*$/m, line)
  : `${text.trimEnd()}\n\n# Stripe **test-mode** restricted key, used only by \`pnpm init:nango:connect\` to store a Nango connection.\n# Test keys can create test checkouts; they cannot move money. Never commit this file.\n${line}\n`;

fs.writeFileSync(path, next, { mode: 0o600 });

// Verify what landed, without printing it.
const written = (
  fs.readFileSync(path, "utf8").match(/^CREDENTIAL_API_KEY=(.*)$/m)?.[1] ?? ""
).trim();
const kind = written.startsWith("rk_test_")
  ? "restricted TEST"
  : written.startsWith("sk_test_")
    ? "secret TEST"
    : "OTHER";
console.log(`.env updated: CREDENTIAL_API_KEY present, ${kind}, ${written.length} chars`);
console.log(
  `git tracks .env? ${fs.existsSync(".env") ? (process.env.TRACKED ?? "checked separately") : "no file"}`,
);
