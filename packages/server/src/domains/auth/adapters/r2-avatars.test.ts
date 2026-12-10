import {
  DeleteObjectCommand,
  type GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
} from "@aws-sdk/client-s3";
import { describe, expect, it, vi } from "vitest";
import { ServiceUnavailableError, ValidationError } from "../../../kernel/errors/domain-error";
import { AVATAR_KEY_PREFIX, avatarObjectKey, avatarUserPrefix } from "../avatar-key";
import { createAvatarStorage, unconfiguredAvatarStorage } from "./r2-avatars";

/**
 * The private avatar bucket adapter (RFC D1/D2/D12).
 *
 * The S3 client is the seam: a fake records the commands, so these tests assert the exact bucket/key/content-type of
 * every write and read without an object store. The properties that matter are the per-user versioned key, that nothing
 * is ever made public, and that a missing object is `null` while a storage failure is a typed 503.
 */
const CONFIG = {
  bucket: "noname-assets",
  endpoint: "http://127.0.0.1:9000",
  accessKeyId: "key",
  secretAccessKey: "secret",
};

function fakeClient(handler: (command: unknown) => unknown = () => ({})) {
  return { send: vi.fn(async (command: unknown) => handler(command)) };
}

describe("avatarObjectKey", () => {
  it("nests every version under the tenant and the person", () => {
    expect(avatarObjectKey("org-1", "user-1", "v1")).toBe(`${AVATAR_KEY_PREFIX}/org-1/user-1/v1`);
    expect(avatarUserPrefix("org-1", "user-1")).toBe(`${AVATAR_KEY_PREFIX}/org-1/user-1/`);
  });

  it("refuses ids that could smuggle a path segment", () => {
    expect(() => avatarObjectKey("org/../other", "user-1", "v1")).toThrow(ValidationError);
    expect(() => avatarObjectKey("org-1", "user/../admin", "v1")).toThrow(ValidationError);
    expect(() => avatarObjectKey("org-1", "user-1", "v/1")).toThrow(ValidationError);
  });
});

describe("createAvatarStorage.put", () => {
  it("writes a freshly versioned private object and returns the pointer", async () => {
    const client = fakeClient();
    const storage = createAvatarStorage(CONFIG, { client: client as never });

    const stored = await storage.put({
      orgId: "org-1",
      userId: "user-1",
      bytes: Buffer.from("webp-bytes"),
      contentType: "image/webp",
    });

    expect(stored.key).toBe(`${AVATAR_KEY_PREFIX}/org-1/user-1/${stored.version}`);
    expect(stored.version).toMatch(/^[0-9a-f]{24}$/);
    const command = client.send.mock.calls[0]?.[0] as PutObjectCommand;
    expect(command).toBeInstanceOf(PutObjectCommand);
    expect(command.input).toMatchObject({
      Bucket: "noname-assets",
      Key: stored.key,
      ContentType: "image/webp",
      CacheControl: "private, max-age=300",
    });
    // No public-read ACL: the object is private even if the prefix is guessed.
    expect(command.input.ACL).toBeUndefined();
  });

  it("gives a replace its own version, so the previous key is never overwritten", async () => {
    const client = fakeClient();
    const storage = createAvatarStorage(CONFIG, { client: client as never });

    const first = await storage.put({
      orgId: "org-1",
      userId: "user-1",
      bytes: Buffer.from("a"),
      contentType: "image/webp",
    });
    const second = await storage.put({
      orgId: "org-1",
      userId: "user-1",
      bytes: Buffer.from("b"),
      contentType: "image/webp",
    });

    expect(first.key).not.toBe(second.key);
    expect(first.version).not.toBe(second.version);
  });

  it("turns a write failure into a typed 503", async () => {
    const client = fakeClient(() => {
      throw new Error("connection refused");
    });
    const storage = createAvatarStorage(CONFIG, { client: client as never });

    await expect(
      storage.put({
        orgId: "org-1",
        userId: "user-1",
        bytes: Buffer.from("a"),
        contentType: "image/webp",
      }),
    ).rejects.toBeInstanceOf(ServiceUnavailableError);
  });
});

describe("createAvatarStorage.get", () => {
  it("returns the stored bytes and type", async () => {
    const client = fakeClient(() => ({
      Body: { transformToByteArray: async () => new Uint8Array([1, 2, 3]) },
      ContentType: "image/webp",
    }));
    const storage = createAvatarStorage(CONFIG, { client: client as never });

    await expect(storage.get("avatars/v1/org-1/user-1/v1")).resolves.toEqual({
      bytes: Buffer.from([1, 2, 3]),
      contentType: "image/webp",
    });
    const command = client.send.mock.calls[0]?.[0] as GetObjectCommand;
    expect(command.input).toEqual({ Bucket: "noname-assets", Key: "avatars/v1/org-1/user-1/v1" });
  });

  it("answers null when the object is gone — a deleted avatar is not an error", async () => {
    const notFound = Object.assign(new Error("NoSuchKey"), { name: "NoSuchKey" });
    const client = fakeClient(() => {
      throw notFound;
    });
    const storage = createAvatarStorage(CONFIG, { client: client as never });

    await expect(storage.get("avatars/v1/org-1/user-1/v1")).resolves.toBeNull();
  });

  it("normalises a 404 status to null as well", async () => {
    const notFound = Object.assign(new Error("gone"), { $metadata: { httpStatusCode: 404 } });
    const client = fakeClient(() => {
      throw notFound;
    });
    const storage = createAvatarStorage(CONFIG, { client: client as never });

    await expect(storage.get("k")).resolves.toBeNull();
  });

  it("propagates any other read failure as a 503", async () => {
    const client = fakeClient(() => {
      throw new Error("slow down");
    });
    const storage = createAvatarStorage(CONFIG, { client: client as never });

    await expect(storage.get("k")).rejects.toBeInstanceOf(ServiceUnavailableError);
  });

  it("refuses a response without a body rather than returning empty bytes", async () => {
    const client = fakeClient(() => ({ ContentType: "image/webp" }));
    const storage = createAvatarStorage(CONFIG, { client: client as never });

    await expect(storage.get("k")).rejects.toBeInstanceOf(ServiceUnavailableError);
  });
});

describe("createAvatarStorage delete", () => {
  it("deletes one key", async () => {
    const client = fakeClient();
    const storage = createAvatarStorage(CONFIG, { client: client as never });

    await storage.delete("avatars/v1/org-1/user-1/v1");

    const command = client.send.mock.calls[0]?.[0] as DeleteObjectCommand;
    expect(command).toBeInstanceOf(DeleteObjectCommand);
    expect(command.input).toEqual({ Bucket: "noname-assets", Key: "avatars/v1/org-1/user-1/v1" });
  });

  it("removes every version for one person, following pagination", async () => {
    const listCalls: ListObjectsV2Command[] = [];
    const deleted: string[] = [];
    const client = fakeClient((command) => {
      if (command instanceof ListObjectsV2Command) {
        listCalls.push(command);
        return listCalls.length === 1
          ? {
              Contents: [{ Key: "avatars/v1/org-1/user-1/a" }],
              IsTruncated: true,
              NextContinuationToken: "next",
            }
          : { Contents: [{ Key: "avatars/v1/org-1/user-1/b" }], IsTruncated: false };
      }
      if (command instanceof DeleteObjectCommand) {
        deleted.push(command.input.Key ?? "");
        return {};
      }
      throw new Error("unexpected command");
    });
    const storage = createAvatarStorage(CONFIG, { client: client as never });

    await storage.deleteAllForUser("org-1", "user-1");

    expect(listCalls[0]?.input).toMatchObject({
      Prefix: "avatars/v1/org-1/user-1/",
      ContinuationToken: undefined,
    });
    expect(listCalls[1]?.input).toMatchObject({ ContinuationToken: "next" });
    expect(deleted).toEqual(["avatars/v1/org-1/user-1/a", "avatars/v1/org-1/user-1/b"]);
    // Never another person's prefix.
    for (const key of deleted) expect(key.startsWith("avatars/v1/org-1/user-1/")).toBe(true);
  });
});

describe("unconfiguredAvatarStorage", () => {
  it("refuses every operation with a typed 503 instead of pretending success", async () => {
    const storage = unconfiguredAvatarStorage();
    await expect(
      storage.put({
        orgId: "org-1",
        userId: "user-1",
        bytes: Buffer.from("x"),
        contentType: "image/webp",
      }),
    ).rejects.toBeInstanceOf(ServiceUnavailableError);
    await expect(storage.get("k")).rejects.toBeInstanceOf(ServiceUnavailableError);
    await expect(storage.delete("k")).rejects.toBeInstanceOf(ServiceUnavailableError);
    await expect(storage.deleteAllForUser("org-1", "user-1")).rejects.toBeInstanceOf(
      ServiceUnavailableError,
    );
  });
});
