import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * `SRV-C-03` step 0: freeze the publish surface before migrating 45 call sites.
 *
 * The outbox round moves every `eventBus.publish` call into a transaction-bound write. That diff is only reviewable if the set of call sites cannot
 * change underneath it, and only checkable if the current set is recorded — so this ratchet pins the count and prints the grouping by domain. It is
 * a guard, not a fix: it passes today and fails when a publisher is added outside the outbox.
 */
const SERVER_SRC = path.resolve(__dirname);

/**
 * Measured 2026-12-02 before the outbox migration (SRV-C-03): 34 real call sites, not the 45 the finding estimated. Lower it as sites migrate; never raise it.
 *
 * Lowered to 22 the same day: the documents domain's twelve publishes now go through **one seam** (`publish-document-event.ts`), which is the prerequisite the
 * transactional outbox needs — a single place to attach instead of a dozen to chase. The count can only fall from here.
 */
// 22 -> 21 (2026-12-04): the two identical SENT announcements (push and mail) became one publisher inside
// delivery/transitions.ts. The ratchet bans growth; a decrease with a named cause is a consolidation.
// 21 -> 22 (2026-12-05): the provider delivery callback (`apply-event.ts`) announces the normalized outcome to the
// workflow `await` intake — one durable row was already written, and this is the only place the callback can reach the
// engine without notifications importing workflows. The workflows consumer removes a *polling* gap, not a publish site.
// 22 -> 24 (2026-12-05): a completed hosted checkout announces `commerce.checkout.paid` from the provider-event worker,
// and the forms composition passes an `emit` closure that publishes `forms.payment_settled` — two named call sites, each
// after the durable row exists. Both remove a polling gap rather than adding a second writer.
// 24 -> 25 (2026-12-26): L104 adds `auth.project_roles.changed`, a cache-invalidation hint published after ZITADEL
// accepted a role write. It is not durable state and needs no outbox/replay: the 30s project-role TTL is the backstop,
// so a lost fan-out costs at most one TTL of staleness (recorded in docs/2026-12-26/AUTH-LIFECYCLE-HYGIENE.md).
const PUBLISH_SITES = 25;

function files(dir: string, found: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files(full, found);
    else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) found.push(full);
  }
  return found;
}

/**
 * Every file allowed to publish directly, with the determination that lets it.
 * `outbox` writes through the relay; `durable-row` publishes only after the row recorded the state; `exclusion` is the
 * telemetry allowlist recorded in OWNER-DECISIONS-TAKEN.json; `cache-hint` is a best-effort invalidation signal whose
 * correctness is bounded by a TTL backstop (L104 decision, docs/2026-12-26/AUTH-LIFECYCLE-HYGIENE.md).
 */
const CLASSIFIED: Record<string, "outbox" | "durable-row" | "exclusion" | "cache-hint"> = {
  "domains/documents/publish-document-event.ts": "durable-row",
  "domains/flags/evaluation.ts": "exclusion",
  "domains/integrations/provider-event-worker.ts": "durable-row",
  "domains/runtime/engine.ts": "durable-row",
  "domains/runtime/transition-relay.ts": "outbox",
  "domains/notifications/outbound.ts": "durable-row",
  "domains/notifications/delivery/transitions.ts": "durable-row",
  // The provider callback publishes the normalized delivery outcome (delivered/bounced/failed) after the delivery row and
  // its event row were written — the workflow `await` intake is the consumer. Durable row first, announcement second.
  "domains/notifications/adapters/webhooks/apply-event.ts": "durable-row",
  "domains/webhooks/outbound-worker.ts": "durable-row",
  // Infrastructure, not domain publishers: startup announcements, the aggregate-root flush helper the domains call, and the bus transport itself.
  "bootstrap.ts": "durable-row",
  "platform/aggregate-root.ts": "durable-row",
  "kernel/runtime/redis-fanout.ts": "durable-row",
  // Fire-and-forget cache-invalidation hint after a ZITADEL role write; TTL is the durability backstop.
  "kernel/auth/service-authorizations.ts": "cache-hint",
};

function publishSites(): { file: string; domain: string }[] {
  return (
    files(SERVER_SRC)
      // The outbox relay is the one publisher this ratchet is named after: every site it replaces *leaves* the count, and the relay itself is the single new one.
      // Exempting it by path keeps the number falling as migrations land, instead of rising by one for the mechanism that makes them possible.
      .filter(
        (file) =>
          !path.relative(SERVER_SRC, file).replaceAll("\\", "/").startsWith("kernel/outbox/"),
      )
      .filter((file) => /eventBus\.publish\(/.test(fs.readFileSync(file, "utf8")))
      .flatMap((file) => {
        const source = fs.readFileSync(file, "utf8");
        const count = (source.match(/eventBus\.publish\(/g) ?? []).length;
        const relative = path.relative(SERVER_SRC, file).replaceAll("\\", "/");
        const domain = /domains\/([^/]+)\//.exec(relative)?.[1] ?? "root";
        return Array.from({ length: count }, () => ({ file: relative, domain }));
      })
  );
}

describe("event publisher surface", () => {
  it("has the relay as the one exempt publisher, so the exemption is real", () => {
    // An exemption for a module that no longer publishes would hide a missing relay; this asserts the thing being exempted exists and does the publishing.
    const relay = fs.readFileSync(path.join(SERVER_SRC, "kernel/outbox/relay.ts"), "utf8");
    expect(relay).toContain("eventBus.publish(");
  });

  it("classifies every direct publisher, so a new one cannot slip in", () => {
    const files = [...new Set(publishSites().map((site) => site.file))].sort();
    const unclassified = files.filter((file) => !(file in CLASSIFIED));
    expect(unclassified).toEqual([]);
    // The list may not list files that no longer publish either: an inventory that overstates the surface is as misleading as one that omits it.
    const stale = Object.keys(CLASSIFIED).filter((file) => !files.includes(file));
    expect(stale).toEqual([]);
  });

  it("does not grow outside the outbox migration", () => {
    const sites = publishSites();
    const byDomain = new Map<string, number>();
    for (const site of sites) byDomain.set(site.domain, (byDomain.get(site.domain) ?? 0) + 1);

    // The message carries the grouping, so a failure says where the growth is instead of only how much.
    expect(
      `${sites.length} (${[...byDomain].map(([domain, count]) => `${domain}:${count}`).join(", ")})`,
    ).toBe(
      `${PUBLISH_SITES} (${[...byDomain].map(([domain, count]) => `${domain}:${count}`).join(", ")})`,
    );
  });
});
