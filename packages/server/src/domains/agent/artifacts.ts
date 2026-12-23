import type { StateMachineDefinition, StateMachineStateDefinition } from "../runtime/ports";
import type { AgentArtifact } from "./types";

export interface ArtifactCollector {
  push(artifact: AgentArtifact): void;
  list(): AgentArtifact[];
}

export function createArtifactCollector(): ArtifactCollector {
  const artifacts: AgentArtifact[] = [];
  return {
    push(artifact) {
      artifacts.push(artifact);
    },
    list() {
      return [...artifacts];
    },
  };
}

export function extractLayoutSpec(response: unknown): Record<string, unknown> {
  if (response && typeof response === "object" && !Array.isArray(response)) {
    const row = response as Record<string, unknown>;
    if (row.spec && typeof row.spec === "object" && !Array.isArray(row.spec)) {
      return row.spec as Record<string, unknown>;
    }
    return row;
  }
  // No fabricated tree here: an empty object fails the strict spec validator, so the model gets the
  // validation problems on its retry instead of a renderable-looking legacy tree being proposed.
  return {};
}

export function extractContentData(response: unknown): Record<string, unknown> {
  if (response && typeof response === "object" && !Array.isArray(response)) {
    return response as Record<string, unknown>;
  }
  return { title: "Generated content", body: String(response ?? "") };
}

function normalizeStateMachineState(raw: unknown): StateMachineStateDefinition {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const row = raw as Record<string, unknown>;
  const state: StateMachineStateDefinition = {};

  if (row.on && typeof row.on === "object" && !Array.isArray(row.on)) {
    const on: Record<string, { target: string }> = {};
    for (const [event, transition] of Object.entries(row.on as Record<string, unknown>)) {
      if (transition && typeof transition === "object" && !Array.isArray(transition)) {
        const target = (transition as Record<string, unknown>).target;
        if (typeof target === "string") {
          on[event] = { target };
        }
      }
    }
    if (Object.keys(on).length > 0) state.on = on;
  }

  if (row.final === true || row.type === "final") {
    state.final = true;
  }

  return state;
}

export function extractStateMachineDefinition(
  response: unknown,
  stateMachineType: string,
): StateMachineDefinition {
  if (response && typeof response === "object" && !Array.isArray(response)) {
    const row = response as Record<string, unknown>;
    const name =
      typeof row.name === "string" && row.name.trim().length > 0
        ? row.name.trim()
        : stateMachineType;
    const initial = typeof row.initial === "string" ? row.initial : "idle";
    const rawStates = row.states;
    if (rawStates && typeof rawStates === "object" && !Array.isArray(rawStates)) {
      const states: Record<string, StateMachineStateDefinition> = {};
      for (const [stateName, stateRaw] of Object.entries(rawStates as Record<string, unknown>)) {
        states[stateName] = normalizeStateMachineState(stateRaw);
      }
      if (Object.keys(states).length > 0) {
        return { name, initial, states };
      }
    }
  }

  return {
    name: stateMachineType,
    initial: "idle",
    states: {
      idle: { on: { start: { target: "active" } } },
      active: { on: { complete: { target: "done" } } },
      done: { final: true },
    },
  };
}
