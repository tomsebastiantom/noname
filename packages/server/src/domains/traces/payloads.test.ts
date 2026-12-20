import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_TRACE_POLICY,
  isSensitiveTraceKey,
  prepareTraceMetadata,
  prepareTracePayload,
  resolveTracePolicy,
} from "./payloads";
import type { TracePayloadOffloadInput, TraceStoreError } from "./types";

const CONTEXT = {
  orgId: "org-1",
  traceId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  spanId: "1111111111111111",
  kind: "tool_call" as const,
  field: "args" as const,
};

function parseInline(payload: { inlineJson: string }): unknown {
  return JSON.parse(payload.inlineJson);
}

describe("trace payload redaction and offload", () => {
  it("redacts sensitive keys recursively by default while keeping token counts", async () => {
    const policy = resolveTracePolicy(undefined);
    const payload = await prepareTracePayload(
      {
        password: "p@ss",
        authorization: "Bearer abc",
        nested: {
          apiKey: "sk-1",
          access_token: "tok",
          max_tokens: 500,
          prompt_tokens: 12,
          safe: "visible",
        },
        items: [{ secret: "x" }, { cookie: "sid" }],
      },
      CONTEXT,
      policy,
      null,
      () => {},
    );

    expect(parseInline(payload)).toEqual({
      password: "[REDACTED]",
      authorization: "[REDACTED]",
      nested: {
        apiKey: "[REDACTED]",
        access_token: "[REDACTED]",
        max_tokens: 500,
        prompt_tokens: 12,
        safe: "visible",
      },
      items: [{ secret: "[REDACTED]" }, { cookie: "[REDACTED]" }],
    });
    expect(payload.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(payload.bytes).toBe(Buffer.byteLength(payload.inlineJson, "utf8"));
    expect(payload.ref).toBeNull();
  });

  it("supports full mode, policy-none and custom redaction keys", async () => {
    const full = resolveTracePolicy({ mode: "full" });
    const fullPayload = await prepareTracePayload(
      { password: "p@ss", safe: 1 },
      CONTEXT,
      full,
      null,
      () => {},
    );
    expect(parseInline(fullPayload)).toEqual({ password: "p@ss", safe: 1 });

    const none = resolveTracePolicy({ mode: "none" });
    const nonePayload = await prepareTracePayload(
      { password: "p@ss" },
      CONTEXT,
      none,
      null,
      () => {},
    );
    expect(parseInline(nonePayload)).toEqual({ _trace_omitted: "policy" });
    expect(nonePayload.sha256).toBeNull();
    expect(nonePayload.bytes).toBeNull();

    const custom = resolveTracePolicy({ redactKeys: ["ssn", "customerId"] });
    expect(isSensitiveTraceKey("user_ssn", custom)).toBe(true);
    expect(isSensitiveTraceKey("customer_id", custom)).toBe(true);
    expect(isSensitiveTraceKey("name", custom)).toBe(false);
  });

  it("offloads content over the inline limit with only a reference and hash stored", async () => {
    const policy = resolveTracePolicy({ maxInlineBytes: 32 });
    const offload = vi.fn(async (input: TracePayloadOffloadInput) => ({
      storageKey: `traces/${input.field}`,
    }));
    const payload = await prepareTracePayload(
      { prompt: "a".repeat(100), password: "secret" },
      CONTEXT,
      policy,
      offload,
      () => {},
    );

    expect(offload).toHaveBeenCalledTimes(1);
    const offloaded = offload.mock.calls[0]?.[0] as TracePayloadOffloadInput;
    expect(offloaded.body).not.toContain("secret");
    expect(offloaded.body).toContain("[REDACTED]");
    expect(offloaded.contentType).toBe("application/json");
    expect(payload.ref).toEqual({
      storageKey: "traces/args",
      sha256: payload.sha256,
      bytes: payload.bytes,
    });
    expect(parseInline(payload)).toEqual({
      _trace_omitted: "offloaded",
      sha256: payload.sha256,
      bytes: payload.bytes,
    });
    expect(payload.inlineJson.length).toBeLessThan(200);
  });

  it("keeps only a hash/size marker when content is too large and no offload hook exists", async () => {
    const policy = resolveTracePolicy({ maxInlineBytes: 16 });
    const payload = await prepareTracePayload(
      { prompt: "a".repeat(100) },
      CONTEXT,
      policy,
      null,
      () => {},
    );

    expect(payload.ref).toBeNull();
    expect(payload.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(parseInline(payload)).toMatchObject({ _trace_omitted: "inline_limit" });
    expect(payload.inlineJson).not.toContain("aaaa");
  });

  it("offloads every payload in reference mode and reports an unavailable offloader", async () => {
    const policy = resolveTracePolicy({ mode: "reference" });
    const unavailable = await prepareTracePayload({ ok: true }, CONTEXT, policy, null, () => {});
    expect(parseInline(unavailable)).toMatchObject({ _trace_omitted: "offload_unavailable" });

    const offload = vi.fn(async () => ({ storageKey: "blob/1" }));
    const referenced = await prepareTracePayload({ ok: true }, CONTEXT, policy, offload, () => {});
    expect(referenced.ref?.storageKey).toBe("blob/1");
    expect(offload).toHaveBeenCalledTimes(1);
  });

  it("reports an offload failure and never throws into the traced run", async () => {
    const errors: TraceStoreError[] = [];
    const policy = resolveTracePolicy({ mode: "reference" });
    const offload = vi.fn(async () => {
      throw new Error("object store down");
    });

    const payload = await prepareTracePayload({ ok: true }, CONTEXT, policy, offload, (error) =>
      errors.push(error),
    );

    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ operation: "offload", orgId: "org-1" });
    expect(parseInline(payload)).toMatchObject({ _trace_omitted: "offload_failed" });
    expect(payload.ref).toBeNull();
  });

  it("rejects an offload result without a storage key", async () => {
    const errors: TraceStoreError[] = [];
    const policy = resolveTracePolicy({ mode: "reference" });
    const payload = await prepareTracePayload(
      { ok: true },
      CONTEXT,
      policy,
      async () => ({ storageKey: "   " }),
      (error) => errors.push(error),
    );
    expect(errors[0]?.operation).toBe("offload");
    expect(errors[0]?.cause).toMatchObject({
      code: "TRACE_INVALID_OFFLOAD_REF",
      httpStatus: 502,
    });
    expect(parseInline(payload)).toMatchObject({ _trace_omitted: "offload_failed" });
  });

  it("serializes circular and BigInt payloads safely", async () => {
    const cyclic: Record<string, unknown> = { count: 2n };
    cyclic.self = cyclic;
    const payload = await prepareTracePayload(
      cyclic,
      CONTEXT,
      resolveTracePolicy(undefined),
      null,
      () => {},
    );
    expect(parseInline(payload)).toEqual({ count: "2", self: "[Circular]" });
  });

  it("redacts and bounds metadata, omitting it entirely for policy none", () => {
    const policy = resolveTracePolicy({ maxInlineBytes: 100 });
    const metadata = prepareTraceMetadata({ password: "x", step: "s1" }, policy);
    expect(JSON.parse(metadata)).toEqual({ password: "[REDACTED]", step: "s1" });
    expect(prepareTraceMetadata({ prompt: "a".repeat(200) }, policy)).toContain('"inline_limit"');
    expect(prepareTraceMetadata({ step: "s1" }, resolveTracePolicy({ mode: "none" }))).toContain(
      '"policy"',
    );
  });

  it("validates policy limits instead of accepting a broken retention window", () => {
    expect(resolveTracePolicy(undefined)).toEqual(DEFAULT_TRACE_POLICY);
    expect(() => resolveTracePolicy({ mode: "unknown" as never })).toThrowError(
      /Unknown trace payload mode/,
    );
    expect(() => resolveTracePolicy({ maxInlineBytes: -1 })).toThrowError(
      /maxInlineBytes must be a non-negative integer/,
    );
    expect(() => resolveTracePolicy({ retentionDays: 0 })).toThrowError(
      /retentionDays must be an integer in 1\.\.3650/,
    );
    expect(() => resolveTracePolicy({ retentionPolicy: "  " })).toThrowError(
      /retentionPolicy must be 1\.\.64 characters/,
    );
  });
});
