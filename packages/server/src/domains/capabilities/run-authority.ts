import type { CapabilityExposure } from "@noname/verticals";
import type { RunAuthorityInput, RunChannel } from "../run-tree";
import type { CapabilityRegistry } from "./registry";

/**
 * Which capability exposures a run channel may invoke (AR-B1).
 *
 * `internal` is the trusted server surface (agents, workflow steps): it sees every exposure, so the
 * capabilities that already existed before metadata are still in an internal run's ceiling.
 * `mcp` and `http` are external surfaces and never see an `internal`-only capability. `public` is
 * the audience that needs no authenticated identity; callers still gate it with `publicAccess`.
 */
export const CHANNEL_EXPOSURES: Record<RunChannel, readonly CapabilityExposure[]> = {
  internal: ["internal", "external", "public"],
  mcp: ["external", "public"],
  http: ["external", "public"],
};

export function capabilityExposuresForChannel(channel: RunChannel): readonly CapabilityExposure[] {
  return CHANNEL_EXPOSURES[channel];
}

/**
 * Derive the shared run-tree authority input from the real capability catalogue, the actor's
 * current permissions and the run's channel.
 *
 * Until B2 adds per-agent capability catalogues, the root grant and catalogue are the current
 * registry names (the existing capabilities are the ceiling). The intersection, unknown-permission
 * exclusion and parent-narrowing remain `deriveEffectiveCapabilities`' single implementation.
 */
export function capabilityRunAuthority(
  registry: CapabilityRegistry,
  input: {
    permissions: readonly string[];
    channel: RunChannel;
    /** Narrower explicit root ceiling; omitted means the current catalogue. */
    grantCapabilities?: readonly string[];
  },
): RunAuthorityInput {
  const names = registry.names();
  const allowed = new Set<CapabilityExposure>(CHANNEL_EXPOSURES[input.channel]);
  const channelCapabilities: string[] = [];
  for (const name of names) {
    const definition = registry.definition(name);
    if (definition && allowed.has(definition.exposure)) channelCapabilities.push(name);
  }
  return {
    grantCapabilities: input.grantCapabilities ?? names,
    catalogueCapabilities: names,
    userPermissions: [...input.permissions],
    channelCapabilities,
    permissionOf: (capability) => registry.definition(capability)?.permission ?? null,
  };
}
