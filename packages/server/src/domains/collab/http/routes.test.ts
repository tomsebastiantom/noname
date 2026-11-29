import { afterEach, describe, expect, it, vi } from "vitest";
import { clearSocketTicketExpiry, scheduleSocketTicketExpiry } from "./routes";

function socket() {
  const closes: Array<{ code?: number; reason?: string }> = [];
  const ws = {
    close: (code?: number, reason?: string) => {
      closes.push({ code, reason });
    },
  };
  return { ws, closes };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("collab socket ticket expiry", () => {
  it("closes a socket when its ticket expires", () => {
    vi.useFakeTimers();
    const raw = {};
    const { ws, closes } = socket();
    const now = 1_000_000;

    scheduleSocketTicketExpiry(raw, ws, now / 1000 + 30, () => now);
    expect(closes).toHaveLength(0);

    vi.advanceTimersByTime(30_000);
    expect(closes[0]).toMatchObject({ code: 4401 });
    expect(closes[0]?.reason).toMatch(/expired/);
  });

  it("closes immediately when the ticket is already expired", () => {
    const raw = {};
    const { ws, closes } = socket();
    const now = 1_000_000;

    scheduleSocketTicketExpiry(raw, ws, now / 1000 - 1, () => now);
    expect(closes[0]).toMatchObject({ code: 4401 });
  });

  it("does not fire after the socket closed early", () => {
    vi.useFakeTimers();
    const raw = {};
    const { ws, closes } = socket();
    const now = 1_000_000;

    scheduleSocketTicketExpiry(raw, ws, now / 1000 + 30, () => now);
    clearSocketTicketExpiry(raw);
    vi.advanceTimersByTime(60_000);

    expect(closes).toHaveLength(0);
  });
});
