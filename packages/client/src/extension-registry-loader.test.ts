import { describe, expect, it, vi } from "vitest";
import { type ExtensionLoader, loadExtensionRegistries } from "./extension-registry-loader";

/**
 * EXT-12: the extension wiring was untested because it lived behind the module-federation runtime. These four rules are what "wiring" means here, and each was
 * previously only reachable by loading the whole client.
 */
const loader =
  (module: Awaited<ReturnType<ExtensionLoader>>): ExtensionLoader =>
  async () =>
    module;

const ok = { hostApiVersion: 1, registry: { components: {} } };

describe("extension registry loading", () => {
  it("collects registry, handlers and lifecycle from an enabled extension", async () => {
    const onLogin = vi.fn();
    const loaded = await loadExtensionRegistries(
      ["commerce"],
      {
        commerce: loader({
          ...ok,
          handlers: { checkout: vi.fn() } as never,
          lifecycle: { onLogin },
        }),
      },
      1,
    );

    expect(loaded.registries.map((entry) => entry.name)).toEqual(["commerce"]);
    expect(loaded.actionHandlerFactories).toHaveLength(1);
    expect(loaded.lifecycles[0]?.onLogin).toBe(onLogin);
  });

  it("skips a name that has no loader rather than failing the boot", async () => {
    const loaded = await loadExtensionRegistries(["not-installed"], {}, 1);

    expect(loaded.registries).toEqual([]);
    expect(loaded.actionHandlerFactories).toEqual([]);
  });

  it("refuses a module built against another host API instead of half-wiring it", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const loaded = await loadExtensionRegistries(
      ["stale"],
      { stale: loader({ hostApiVersion: 99, registry: {} }) },
      1,
    );

    expect(loaded.registries).toEqual([]);
    // The name is in the log line; the version detail is in the error it carries.
    expect(consoleError).toHaveBeenCalledWith(
      expect.stringContaining('failed to load extension "stale"'),
      expect.objectContaining({ message: expect.stringContaining("host API 99") }),
    );
    consoleError.mockRestore();
  });

  it("keeps loading the others when one extension throws", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const loaded = await loadExtensionRegistries(
      ["broken", "commerce"],
      {
        broken: async () => {
          throw new Error("bundle failed");
        },
        commerce: loader(ok),
      },
      1,
    );

    // Extensions are additive: one broken bundle must not take the storefront down with it.
    expect(loaded.registries.map((entry) => entry.name)).toEqual(["commerce"]);
    consoleError.mockRestore();
  });
});
