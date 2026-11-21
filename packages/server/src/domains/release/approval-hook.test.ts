import { describe, expect, it } from "vitest";
import { createChannelService } from "./channel-service";
import { createReleasePointerService } from "./pointer-service";
import type {
  ChannelStore,
  PointerStore,
  ReleaseChannelDTO,
  ReleaseDTO,
  ReleaseService,
  TenantReleasePointerDTO,
} from "./ports";

function release(id: string, orgId = "org-1"): ReleaseDTO {
  const now = new Date();
  return {
    id,
    orgId,
    platformVersion: "v1",
    checksVersion: "checks-2026-11-14",
    state: "ready",
    createdBy: "tom",
    createdAt: now,
    updatedAt: now,
    artifacts: [],
  };
}

function fakeReleases(rows: ReleaseDTO[]): ReleaseService {
  return {
    async get(orgId, id) {
      const found = rows.find((candidate) => candidate.id === id && candidate.orgId === orgId);
      if (!found) throw new Error(`unknown release ${id} for ${orgId}`);
      return found;
    },
    async getAnyOrg(id) {
      const found = rows.find((candidate) => candidate.id === id);
      if (!found) throw new Error(`unknown release ${id}`);
      return found;
    },
  } as unknown as ReleaseService;
}

function memoryPointers() {
  const rows = new Map<string, TenantReleasePointerDTO>();
  const store: PointerStore = {
    async get(orgId) {
      return rows.get(orgId) ?? null;
    },
    async set(orgId, releaseId, previousReleaseId, updatedBy) {
      const row: TenantReleasePointerDTO = {
        orgId,
        releaseId,
        previousReleaseId,
        channel: null,
        updatedBy,
        updatedAt: new Date(),
      };
      rows.set(orgId, row);
      return row;
    },
  };
  return { store, rows };
}

const noChannels = {
  async get() {
    return null;
  },
  async list() {
    return [];
  },
  async set() {
    throw new Error("not used");
  },
} as unknown as ChannelStore;

type ApprovalCall = Parameters<NonNullable<Parameters<typeof createReleasePointerService>[4]>>[0];

describe("approval hook — tenant promotion", () => {
  it("approves with the release's checks catalogue before the pointer moves", async () => {
    const { store, rows } = memoryPointers();
    const calls: ApprovalCall[] = [];
    const order: string[] = [];

    const pointer = createReleasePointerService(
      store,
      noChannels,
      fakeReleases([release("r_1")]),
      undefined,
      async (input) => {
        order.push("approve");
        calls.push(input);
      },
    );
    const originalSet = store.set;
    store.set = async (...args) => {
      order.push("set");
      return originalSet(...args);
    };

    await pointer.promote("org-1", "r_1", "tom");

    expect(order).toEqual(["approve", "set"]);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      releaseOrgId: "org-1",
      releaseId: "r_1",
      checksVersion: "checks-2026-11-14",
      actorId: "tom",
      target: { kind: "tenant", name: "org-1" },
    });
    // Same org owns the release and consumes it, so there is no separate tenant to name.
    expect(calls[0].tenantOrgId).toBeUndefined();
    expect(rows.get("org-1")?.releaseId).toBe("r_1");
  });

  it("names the tenant when a platform-owned release is promoted into it", async () => {
    const { store } = memoryPointers();
    const calls: ApprovalCall[] = [];

    const pointer = createReleasePointerService(
      store,
      noChannels,
      fakeReleases([release("r_shared", "platform-org")]),
      undefined,
      async (input) => {
        calls.push(input);
      },
    );

    await pointer.promote("org-1", "r_shared", "svc-release", {
      platformOrgId: "platform-org",
      actorType: "service",
    });

    expect(calls[0]).toMatchObject({
      releaseOrgId: "platform-org",
      tenantOrgId: "org-1",
      target: { kind: "tenant", name: "org-1" },
    });
  });

  it("does not move the pointer when the approval cannot be recorded", async () => {
    const { store, rows } = memoryPointers();
    const pointer = createReleasePointerService(
      store,
      noChannels,
      fakeReleases([release("r_1")]),
      undefined,
      async () => {
        throw new Error("attestation write failed");
      },
    );

    await expect(pointer.promote("org-1", "r_1", "tom")).rejects.toThrow(
      /attestation write failed/,
    );
    expect(rows.size).toBe(0);
  });

  it("does not re-approve a promotion that is already in effect", async () => {
    const { store } = memoryPointers();
    let approvals = 0;
    const pointer = createReleasePointerService(
      store,
      noChannels,
      fakeReleases([release("r_1")]),
      undefined,
      async () => {
        approvals += 1;
      },
    );

    await pointer.promote("org-1", "r_1", "tom");
    await pointer.promote("org-1", "r_1", "tom");

    expect(approvals).toBe(1);
  });
});

describe("approval hook — channel move", () => {
  function channelStore() {
    const rows = new Map<string, ReleaseChannelDTO>();
    const store: ChannelStore = {
      async get(_orgId, channel) {
        return rows.get(channel) ?? null;
      },
      async list() {
        return [...rows.values()];
      },
      async set(orgId, channel, releaseId, previousReleaseId, updatedBy) {
        const row: ReleaseChannelDTO = {
          id: `c-${channel}`,
          orgId,
          channel,
          releaseId,
          previousReleaseId,
          updatedBy,
          updatedAt: new Date(),
        };
        rows.set(channel, row);
        return row;
      },
    };
    return { store, rows };
  }

  it("approves a ring move with the channel as the target", async () => {
    const { store, rows } = channelStore();
    const calls: ApprovalCall[] = [];
    const channels = createChannelService(
      store,
      fakeReleases([release("r_1")]),
      undefined,
      async (input) => {
        calls.push(input);
      },
    );

    await channels.activate("org-1", "canary", "r_1", "tom");

    expect(calls[0]).toMatchObject({
      releaseOrgId: "org-1",
      checksVersion: "checks-2026-11-14",
      target: { kind: "channel", name: "canary" },
    });
    expect(rows.get("canary")?.releaseId).toBe("r_1");
  });

  it("leaves the ring untouched when the approval fails", async () => {
    const { store, rows } = channelStore();
    const channels = createChannelService(
      store,
      fakeReleases([release("r_1")]),
      undefined,
      async () => {
        throw new Error("attestation write failed");
      },
    );

    await expect(channels.activate("org-1", "canary", "r_1", "tom")).rejects.toThrow(
      /attestation write failed/,
    );
    expect(rows.size).toBe(0);
  });
});
