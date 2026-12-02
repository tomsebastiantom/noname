import { gunzipSync } from "fflate";
import { afterEach, describe, expect, it, vi } from "vitest";
import { gzipReplayPayload } from "./replay-compress";

/** gzip magic bytes: 0x1f 0x8b — the cheapest proof that the output is a gzip stream and not raw JSON. */
function isGzip(bytes: Uint8Array): boolean {
  return bytes.length > 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

describe("gzipReplayPayload", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("falls back to synchronous gzip when there is no Worker", async () => {
    vi.stubGlobal("Worker", undefined);
    const payload = JSON.stringify({ events: [{ type: "click", at: 1 }] });

    const bytes = await gzipReplayPayload(payload);

    expect(isGzip(bytes)).toBe(true);
    expect(new TextDecoder().decode(gunzipSync(bytes))).toBe(JSON.stringify(payload));
  });

  it("round-trips a large payload", async () => {
    vi.stubGlobal("Worker", undefined);
    const payload = JSON.stringify({
      events: Array.from({ length: 500 }, (_, i) => ({ i, t: "scroll" })),
    });

    const bytes = await gzipReplayPayload(payload);

    expect(JSON.parse(new TextDecoder().decode(gunzipSync(bytes)))).toEqual(
      JSON.parse(JSON.stringify(payload)),
    );
  });
});
