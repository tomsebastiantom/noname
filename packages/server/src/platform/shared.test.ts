import type { Context } from "hono";
import { describe, expect, it, vi } from "vitest";

describe("shared", () => {
  // Same module-load cost as event-bus.test.ts: importing the bus pulls in ioredis, which can exceed
  // the default 5s timeout under parallel load without any assertion being slow.
  it("event bus publishes and subscribes", { timeout: 20_000 }, async () => {
    const { eventBus } = await import("../kernel/runtime/event-bus");

    const received: unknown[] = [];
    eventBus.subscribe("test.event", async (data) => {
      received.push(data);
    });

    await eventBus.publish("test.event", { value: 42 });
    expect(received).toEqual([{ value: 42 }]);
  });

  it("AggregateRoot collects and flushes events", { timeout: 20_000 }, async () => {
    const { AggregateRoot, flushEvents } = await import("./aggregate-root");
    const { eventBus } = await import("../kernel/runtime/event-bus");

    class TestAggregate extends AggregateRoot {
      doSomething() {
        this.apply("test.done", { ok: true });
      }
    }

    const received: unknown[] = [];
    eventBus.subscribe("test.done", async (data) => {
      received.push(data);
    });

    const entity = new TestAggregate();
    entity.doSomething();
    flushEvents(entity);

    expect(received).toEqual([{ ok: true }]);
  });

  it("DomainError types", async () => {
    const { ConflictError, NotFoundError, UnauthorizedError, ValidationError } = await import(
      "../kernel/errors/domain-error"
    );

    const nf = new NotFoundError("User", "abc");
    expect(nf.message).toBe("User not found: abc");
    expect(nf.httpStatus).toBe(404);

    const ve = new ValidationError("email", "invalid");
    expect(ve.message).toBe("Validation failed for email: invalid");
    expect(ve.httpStatus).toBe(400);

    const ue = new UnauthorizedError("bad credentials");
    expect(ue.httpStatus).toBe(401);

    const ce = new ConflictError("duplicate");
    expect(ce.httpStatus).toBe(409);
  });

  it("handleDomainError maps DomainError to httpStatus", async () => {
    const { handleDomainError } = await import("../kernel/errors/error-handler");
    const { UnauthorizedError, ValidationError } = await import("../kernel/errors/domain-error");
    const json = vi.fn((_body: unknown, status: number) => new Response(null, { status }));
    const c = { json } as unknown as Context;

    handleDomainError(new ValidationError("hero", "missing ref"), c);
    expect(json).toHaveBeenCalledWith(expect.objectContaining({ code: "VALIDATION_ERROR" }), 400);

    json.mockClear();
    handleDomainError(new UnauthorizedError("nope"), c);
    expect(json).toHaveBeenCalledWith(expect.objectContaining({ code: "UNAUTHORIZED" }), 401);
  });

  it("handleDomainError maps postgres unique violation to 409", async () => {
    const { handleDomainError } = await import("../kernel/errors/error-handler");
    const json = vi.fn((_body: unknown, status: number) => new Response(null, { status }));
    const c = { json } as unknown as Context;

    handleDomainError({ cause: { code: "23505", constraint: "content_collections_org_slug" } }, c);
    expect(json).toHaveBeenCalledWith(expect.objectContaining({ code: "CONFLICT" }), 409);
  });
});
