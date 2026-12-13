import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * SRV-C-08 stage 4 — RFC-KERNEL-BOUNDARY rule 3: **`platform/**` imports nothing from `kernel/**`.**
 *
 * The rule was prose with no guard, so stage 4's extraction left 12 edges nobody would have noticed: five created by the move (`aggregate-root`, `retention`,
 * `s3-presign`, `sse-manager`, `swallowed`) and seven older ones from stages 2–3. A rule that only lives in a document is a rule that decays silently — which is
 * exactly what the audit pack is about.
 *
 * The existing edges are recorded rather than ignored, and the list is a **ratchet**: it may shrink, never grow. Each entry names the module and the kernel import it
 * makes, so paying one back means deleting one line here, and adding one means arguing in review why the boundary got worse.
 */
const KNOWN_EDGES: readonly string[] = [
  // Stage 4 (2026-12-04) — created by moving the runtime modules into kernel/runtime.
  "aggregate-root.ts → kernel/runtime/event-bus",
  "retention.ts → kernel/runtime/metrics",
  "s3-presign.ts → kernel/runtime/r2",
  "sse-manager.ts → kernel/runtime/redis-fanout",
  "swallowed.ts → kernel/runtime/metrics",
  // Stages 2–3 — pre-existing, recorded here because this guard is the first thing that could see them.
  "late-bound.ts → kernel/errors/domain-error",
  "logger.ts → kernel/http/request-context",
  "parse-body.ts → kernel/errors/domain-error",
  "production-secrets.ts → kernel/errors/domain-error",
  "site-id.ts → kernel/documents/ports",
  "stream-ticket.ts → kernel/errors/domain-error",
  "worker-runtime.ts → kernel/errors/domain-error",
  // 2026-12-12 — the env contract's production refusal carries a code (SRV-C-05), so it throws the taxonomy's
  // `DomainError` like `production-secrets.ts` above: a boot failure that ever reaches an error handler must not be
  // a bare Error. Same module, same reason as the four entries before it; recorded rather than unrecorded.
  "env-contract.ts → kernel/errors/domain-error",
];

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      out.push(...sourceFiles(path));
      continue;
    }
    if (path.endsWith(".ts") && !path.endsWith(".test.ts")) out.push(path);
  }
  return out;
}

describe("platform does not import kernel (RFC-KERNEL-BOUNDARY rule 3)", () => {
  it("has no edge outside the recorded ratchet list", () => {
    const edges: string[] = [];
    for (const file of sourceFiles("packages/server/src/platform")) {
      const source = readFileSync(file, "utf8");
      for (const match of source.matchAll(/from\s+"([^"]*\/kernel\/[^"]*)"/g)) {
        const name = basename(file);
        // Name the kernel target when the specifier names one, else the first segment, so a new edge reads actionably.
        const target = match[1] ?? "";
        const at = target.indexOf("/kernel/");
        const after = at === -1 ? "" : target.slice(at + "/kernel/".length);
        const segment = after.split("/").slice(0, 2).join("/");
        edges.push(
          `${name} → kernel/${segment ? segment : ""}`.replace(/ → kernel\/$/, " → kernel/"),
        );
      }
    }

    // Compare as sets, and only require that nothing is NEW: paying one back must not fail this test.
    const unrecorded = edges.filter(
      (edge) =>
        !KNOWN_EDGES.some((known) => edge === known || edge.startsWith(known.replace(/\/$/, ""))),
    );

    expect([...new Set(unrecorded)]).toEqual([]);
  });

  it("records every edge that exists, so the list cannot quietly describe a cleaner tree", () => {
    // The other direction: an entry left in the list after the edge is gone would make the ratchet flatter than the codebase.
    const edges = new Set<string>();
    for (const file of sourceFiles("packages/server/src/platform")) {
      const source = readFileSync(file, "utf8");
      if (!/from\s+"[^"]*\/kernel\//.test(source)) continue;
      edges.add(basename(file));
    }

    const stale = KNOWN_EDGES.filter((known) => !edges.has(known.split(" → ")[0] as string));

    expect(stale).toEqual([]);
  });
});
