import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * `SRV-C-03`: every comms event is gated on a marker **the database decided**.
 *
 * The comms family needs no outbox because its row is the state and the event is a hint about it. That reasoning only holds while each publish is inside the branch that won
 * the set-once update — an ungated publish would announce something that did not happen.
 */
const FILES = [
  "packages/server/src/domains/notifications/worker.ts",
  "packages/server/src/domains/notifications/outbound.ts",
];

describe("comms events are gated on durable markers", () => {
  it("publishes only inside an if (confirmed) / if (transitioned) branch", () => {
    const ungated: string[] = [];
    for (const file of FILES) {
      const lines = readFileSync(file, "utf8").split("\n");
      lines.forEach((line, index) => {
        if (!line.includes("eventBus.publish(") || !line.includes("CommsEvents")) return;
        // Look back a few lines for the guard: the publish may be a single-line `if (x)` or the body of a braced one.
        const window = lines.slice(Math.max(0, index - 4), index).join("\n");
        if (!/if \(confirmed\)|if \(transitioned\)/.test(window)) {
          ungated.push(`${file}:${index + 1}`);
        }
      });
    }
    expect(ungated).toEqual([]);
  });
});
