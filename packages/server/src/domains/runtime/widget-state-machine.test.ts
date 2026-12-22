import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runtimeRouteTable } from "@noname/contracts";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { createStateMachineRuntime } from "./engine";
import { createRuntimeRoutes } from "./http/api";
import { createMemoryStateMachineStorage } from "./memory-storage";
import type { StateMachineDefinition } from "./ports";
import type {
  ComputedStart,
  ComputedTransition,
  StartInput,
  TransitionComputer,
  TransitionInput,
} from "./transition-port";

vi.mock("../../kernel/auth/http/deny-unless", () => ({ denyUnless: async () => null }));

/**
 * **The genericity proof** (ADR-RUNTIME-NAMING-AND-AGGREGATE-PORT §D5, §7.1).
 *
 * A fabricated `widget` stateMachine type must create, transition and read through the *unmodified* runtime: the type is
 * data in a JSON definition, not a branch in code. The test therefore declares `widget` as a literal, hands it to the
 * production engine factory through the production storage port, and drives it through the production route family.
 *
 * Two structural claims are asserted as well, because "no runtime change" is only provable if the runtime cannot name a
 * domain:
 *
 * 1. nothing under `domains/runtime/` **imports a vertical at runtime** (value import). One file is exempt and stays
 *    exempt on purpose: `contract-compat.ts` is a compile-time assignability gate (VER-06) made of `import type`, so it
 *    cannot execute and is what keeps the vertical's consumer contract from drifting;
 * 2. there is exactly **one** route family for stateMachine types — the contract's `runtimeRouteTable`, mounted once at
 *    `/api/runtime` — so a second vertical adds rows, never routes.
 *
 * The computer below is a test double of the transition port, not a second engine: production injects the document
 * computer (`domains/workflows/document-computer.ts`). It interprets the definition's own `on` map, which is what makes
 * the point — the definition is the program.
 */

const WIDGET: StateMachineDefinition = {
  name: "widget",
  initial: "idle",
  states: {
    idle: { on: { spin: { target: "spinning" } } },
    spinning: { on: { stop: { target: "done" } } },
    done: { final: true },
  },
};

const definitionComputer: TransitionComputer = {
  start(input: StartInput): ComputedStart {
    return { state: input.definition.initial, context: input.context };
  },
  compute(input: TransitionInput): ComputedTransition {
    const fromState = input.currentState;
    const transition = input.definition.states[fromState]?.on?.[input.event];
    if (!transition) {
      return {
        status: "rejected",
        fromState,
        reason: `"${input.event}" is not a transition of ${fromState}`,
      };
    }
    return {
      status: "transitioned",
      fromState,
      toState: transition.target,
      context: { ...input.context, ...input.params },
    };
  },
};

function harness() {
  const storage = createMemoryStateMachineStorage({ definitions: [WIDGET] });
  const engine = createStateMachineRuntime(storage, {}, { computer: definitionComputer });

  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set("orgId", "org-widget");
    c.set("userId", "user-1");
    await next();
  });
  app.onError((cause, c) => c.json({ error: cause.message }, 409));
  // The scoped lane keeps its cart identity; the widget never is the cart, so it takes the generic lane.
  app.route(
    "/",
    createRuntimeRoutes(engine, { get: async () => ({ publishableKey: "key" }) } as never, "cart"),
  );
  return { app, engine, storage };
}

function filesUnder(directory: string): string[] {
  return readdirSync(directory).flatMap((entry) => {
    const path = join(directory, entry);
    return statSync(path).isDirectory() ? filesUnder(path) : path.endsWith(".ts") ? [path] : [];
  });
}

describe("a fabricated widget stateMachine type needs no runtime change", () => {
  it("creates, transitions and reads a widget through the unmodified engine", async () => {
    const { engine } = harness();

    await engine.define("org-widget", WIDGET);
    const created = await engine.start("org-widget", "widget", { label: "first" });
    expect(created).toMatchObject({
      stateMachine: "widget",
      currentState: "idle",
      context: { label: "first" },
      revision: 1,
      typeVersion: 1,
    });

    const spinning = await engine.transition("org-widget", created.id, "spin", { colour: "red" });
    expect(spinning).toMatchObject({
      stateMachine: "widget",
      currentState: "spinning",
      context: { label: "first", colour: "red" },
      revision: 2,
    });

    const done = await engine.transition("org-widget", created.id, "stop", {}, 2);
    expect(done).toMatchObject({ currentState: "done", revision: 3 });

    const read = await engine.getInstance("org-widget", created.id);
    expect(read).toMatchObject({ stateMachine: "widget", currentState: "done" });

    // The type is data: the same engine also runs the cart with no code change in either direction.
    await engine.define("org-widget", {
      ...WIDGET,
      name: "cart",
      initial: "active",
      states: { active: { on: { addToCart: { target: "active" } } } },
    });
    const cart = await engine.start("org-widget", "cart", {});
    expect(cart.stateMachine).toBe("cart");
    expect(cart.currentState).toBe("active");
  });

  it("serves the widget over the one generic route family", async () => {
    const { app } = harness();

    await app
      .request("/start", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ stateMachine: "widget", context: { label: "http" } }),
      })
      .then(async (response) => {
        expect(response.status).toBe(201);
        const body = (await response.json()) as {
          data: { stateMachine: string; id: string };
        };
        expect(body.data.stateMachine).toBe("widget");

        const moved = await app.request(`/${body.data.id}/spin`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({}),
        });
        expect(moved.status).toBe(200);
        const movedBody = (await moved.json()) as { data: { currentState: string } };
        expect(movedBody.data.currentState).toBe("spinning");

        const read = await app.request(`/instances/${body.data.id}`);
        expect(read.status).toBe(200);
        const readBody = (await read.json()) as { data: { stateMachine: string } };
        expect(readBody.data.stateMachine).toBe("widget");
      });

    // One family: every descriptor in the contract's route table lives under the same prefix.
    const paths = Object.values(runtimeRouteTable).map((route) => route.path);
    expect(new Set(paths.map((path) => path.split("/").slice(0, 3).join("/")))).toEqual(
      new Set(["/api/runtime"]),
    );
  });

  it("imports no vertical on its execution path", () => {
    const root = fileURLToPath(new URL(".", import.meta.url));
    // Only the execution path is asserted. A `*.test.ts` never ships; `cutover-test-stack.ts` is the in-process
    // harness those tests build; `contract-compat.ts` is a compile-time assignability gate made of `import type`
    // (VER-06). None of the three can execute, and each has a reason to name the vertical that is not "the runtime
    // depends on it". Every other file in this domain must not mention a vertical at all.
    const exempt = new Set(["contract-compat.ts", "cutover-test-stack.ts"]);
    const offenders: string[] = [];
    for (const file of filesUnder(root)) {
      const name = file.split(/[\\/]/).at(-1) ?? "";
      if (name.endsWith(".test.ts") || exempt.has(name)) continue;
      const source = readFileSync(file, "utf8");
      if (/^\s*import\s+(?!type\b)[^;]*from\s+"@noname\/verticals/m.test(source)) {
        offenders.push(file);
      }
    }
    expect(offenders).toEqual([]);
  });
});
