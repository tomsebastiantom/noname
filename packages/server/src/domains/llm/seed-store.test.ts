import { describe, expect, it, vi } from "vitest";
import { createPostgresLlmSeedStore } from "./seed-store";

/**
 * L116 review follow-up: the seeder pre-checks provider names by listing them, but two concurrent
 * seed processes can pass that check and race the provider-name unique index. The seed store uses
 * the same 23505 translation as the runtime adapter so the loser gets the typed conflict.
 */
describe("LLM Postgres seed store provider-name conflicts", () => {
  function fakeInsertDb(error: unknown) {
    const values = vi.fn(() => {
      throw error;
    });
    const insert = vi.fn(() => ({ values }));
    return { db: { insert } as never, insert, values };
  }

  it("maps a provider-name 23505 during seed insert to LLM_PROVIDER_CONFLICT", async () => {
    for (const constraint of [
      "llm_providers_platform_name_unique",
      "llm_providers_platform_name_ci_unique",
    ]) {
      const fake = fakeInsertDb({ cause: { code: "23505", constraint } });
      const store = createPostgresLlmSeedStore(fake.db, new Date("2026-12-26T12:00:00.000Z"));
      await expect(
        store.insertProvider({
          id: "00000000-0000-4000-8000-000000000001",
          name: "OpenAI",
          kind: "openai_compatible",
          baseUrl: "https://api.openai.com/v1",
        }),
        constraint,
      ).rejects.toMatchObject({ code: "LLM_PROVIDER_CONFLICT", httpStatus: 409 });
    }
  });

  it("rethrows a non-name unique violation unchanged", async () => {
    const unrelated = { cause: { code: "23505", constraint: "llm_models_provider_model_unique" } };
    const fake = fakeInsertDb(unrelated);
    const store = createPostgresLlmSeedStore(fake.db);
    await expect(
      store.insertProvider({
        id: "00000000-0000-4000-8000-000000000001",
        name: "OpenAI",
        kind: "openai_compatible",
        baseUrl: "https://api.openai.com/v1",
      }),
    ).rejects.toBe(unrelated);
  });
});
