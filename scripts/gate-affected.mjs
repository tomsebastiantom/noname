/**
 * Affected-test selection for the merge gate profile.
 *
 * Changed paths map to the narrowest test root: a server domain directory, the
 * owning package, or the scripts suite. Changes to shared/core packages fall
 * back to the full package test run. Documentation-only changes select nothing.
 */
const SHARED_PACKAGES = new Set(["contracts", "shared", "http", "retry", "signing"]);

export function selectAffectedTestTargets(changedFiles) {
  const targets = new Set();
  let broad = false;
  for (const raw of changedFiles ?? []) {
    const file = String(raw).trim().replaceAll("\\", "/");
    if (!file) continue;
    if (
      file === "package.json" ||
      file === "bun.lock" ||
      file === "bun.lockb" ||
      file.startsWith("tsconfig") ||
      file.startsWith("packages/contracts/") ||
      file.startsWith("packages/shared/") ||
      file.startsWith("packages/http/") ||
      file.startsWith("packages/retry/") ||
      file.startsWith("packages/signing/")
    ) {
      broad = true;
      continue;
    }
    if (file.startsWith("packages/server/src/domains/")) {
      const rest = file.slice("packages/server/src/domains/".length);
      const domain = rest.split("/")[0];
      if (domain) targets.add(`packages/server/src/domains/${domain}`);
      continue;
    }
    if (file.startsWith("packages/server/drizzle/")) {
      targets.add("packages/server/src/migration-index-safety.test.ts");
      targets.add("packages/server/src/migration-journal.test.ts");
      targets.add("packages/server/src/domains/release");
      continue;
    }
    if (file.startsWith("packages/server/")) {
      targets.add("packages/server");
      continue;
    }
    if (file.startsWith("packages/")) {
      const parts = file.split("/");
      const pkg = parts[1];
      if (pkg && pkg !== "README.md") {
        if (SHARED_PACKAGES.has(pkg)) broad = true;
        else targets.add(`packages/${pkg}`);
      }
      continue;
    }
    if (file.startsWith("scripts/")) {
      targets.add("scripts");
      continue;
    }
    // docs/, deploy/, .github/, .dsh/, .lead/, apps/docs/ — not test-bearing.
  }
  if (broad) {
    return {
      broad: true,
      targets: [...targets, "packages"].sort(),
      reason: "shared core file changed",
    };
  }
  return {
    broad: false,
    targets: [...targets].sort(),
    reason: targets.size ? "affected scope" : "no test-bearing files",
  };
}
