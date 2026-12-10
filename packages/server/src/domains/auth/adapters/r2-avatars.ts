import { randomBytes } from "node:crypto";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  type GetObjectCommandOutput,
  ListObjectsV2Command,
  type ListObjectsV2CommandOutput,
  PutObjectCommand,
  type S3Client,
} from "@aws-sdk/client-s3";
import { ServiceUnavailableError, ValidationError } from "../../../kernel/errors/domain-error";
import { createS3Client, type R2Config, r2ConfigFromEnv } from "../../../kernel/runtime/r2";
import { noteSwallowed } from "../../../platform/swallowed";
import type { AvatarRef, AvatarStorage } from "../ports";

/**
 * Avatar object storage over the **private** bucket only (RFC D1/D2/D12).
 *
 * Key layout is `avatars/v1/<orgId>/<userId>/<version>`: the org and user segments keep tenants and people in disjoint
 * namespaces, and the random version gives each write a fresh address. That is what makes replace/delete deterministic
 * (unlike the documents domain's content-addressed keys) and what lets the stable read route cache-bust with `?v=`.
 *
 * There is no `promote()` and no public bucket in this adapter. Public avatar *delivery* is a tenant policy on the read
 * route (RFC D12), so the bytes never leave this private bucket.
 *
 * `unconfiguredAvatarStorage()` is the composition's answer when R2 is not configured: every operation is a typed 503,
 * so a deployment without storage still boots and refuses an upload honestly instead of writing placeholder rows.
 */
export const AVATAR_KEY_PREFIX = "avatars/v1";

/** ZITADEL org and user ids are opaque identifiers; the key segments must not smuggle a path separator. */
const SAFE_SEGMENT = /^[A-Za-z0-9_-]+$/;

function assertSafeSegment(field: string, value: string): void {
  if (!SAFE_SEGMENT.test(value)) {
    throw new ValidationError(field, `avatar keys require an identifier-shaped ${field}`);
  }
}

export function avatarObjectKey(orgId: string, userId: string, version: string): string {
  assertSafeSegment("orgId", orgId);
  assertSafeSegment("userId", userId);
  assertSafeSegment("version", version);
  return `${AVATAR_KEY_PREFIX}/${orgId}/${userId}/${version}`;
}

/** Every version of one person's avatar lives under this prefix. */
export function avatarUserPrefix(orgId: string, userId: string): string {
  assertSafeSegment("orgId", orgId);
  assertSafeSegment("userId", userId);
  return `${AVATAR_KEY_PREFIX}/${orgId}/${userId}/`;
}

export interface R2AvatarStorageOptions {
  /** Injected in tests; the composition root leaves it out. */
  client?: S3Client;
}

/** A short random version: unguessable enough to defeat enumeration and stable for `?v=` cache-busting. */
function newAvatarVersion(): string {
  return randomBytes(12).toString("hex");
}

export function createAvatarStorage(
  config?: R2Config | null,
  options: R2AvatarStorageOptions = {},
): AvatarStorage {
  const cfg = config ?? r2ConfigFromEnv();
  if (!cfg) {
    throw new ServiceUnavailableError(
      "Avatar storage requires R2 config. Set R2_BUCKET, R2_ENDPOINT, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY.",
    );
  }

  const bucket = cfg.bucket;
  const client = options.client ?? createS3Client(cfg);

  async function deleteKey(key: string): Promise<void> {
    try {
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
    } catch (cause) {
      throw new ServiceUnavailableError("Avatar storage could not delete the object", {
        cause: cause instanceof Error ? cause.message : String(cause),
      });
    }
  }

  return {
    async put(input): Promise<AvatarRef> {
      const version = newAvatarVersion();
      const key = avatarObjectKey(input.orgId, input.userId, version);
      try {
        await client.send(
          new PutObjectCommand({
            Bucket: bucket,
            Key: key,
            Body: input.bytes,
            ContentType: input.contentType,
            // A private object still carries the read policy the route sets, so a direct bucket read cannot outlive it.
            CacheControl: "private, max-age=300",
          }),
        );
      } catch (cause) {
        throw new ServiceUnavailableError("Avatar storage could not write the object", {
          cause: cause instanceof Error ? cause.message : String(cause),
        });
      }
      return { key, version };
    },

    async get(key) {
      let response: GetObjectCommandOutput;
      try {
        response = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
      } catch (cause) {
        const error = cause as { name?: string; $metadata?: { httpStatusCode?: number } };
        if (error.name === "NoSuchKey" || error.name === "NotFound") return null;
        if (error.$metadata?.httpStatusCode === 404) return null;
        throw new ServiceUnavailableError("Avatar storage could not read the object", {
          cause: cause instanceof Error ? cause.message : String(cause),
        });
      }
      const body = response.Body as
        | { transformToByteArray?: () => Promise<Uint8Array> }
        | undefined;
      if (typeof body?.transformToByteArray !== "function") {
        throw new ServiceUnavailableError("Avatar storage returned no object body");
      }
      return {
        bytes: Buffer.from(await body.transformToByteArray()),
        contentType: response.ContentType ?? "application/octet-stream",
      };
    },

    delete: deleteKey,

    async deleteAllForUser(orgId, userId) {
      const prefix = avatarUserPrefix(orgId, userId);
      let continuationToken: string | undefined;
      for (let page = 0; page < 10; page += 1) {
        let listing: ListObjectsV2CommandOutput;
        try {
          listing = await client.send(
            new ListObjectsV2Command({
              Bucket: bucket,
              Prefix: prefix,
              ContinuationToken: continuationToken,
            }),
          );
        } catch (cause) {
          throw new ServiceUnavailableError("Avatar storage could not list the user's objects", {
            cause: cause instanceof Error ? cause.message : String(cause),
          });
        }
        for (const object of listing.Contents ?? []) {
          if (object.Key) await deleteKey(object.Key);
        }
        if (!listing.IsTruncated || !listing.NextContinuationToken) return;
        continuationToken = listing.NextContinuationToken;
      }
      // More than ten pages of one person's avatars is not a real state; the pointer is already gone, so record the
      // bounded remainder rather than looping forever behind a buggy listing.
      noteSwallowed("auth.avatar-delete-all-pages", { orgId, userId });
    },
  };
}

/** The composition's refusal adapter: a deployment without R2 boots, and an avatar write is a typed 503. */
export function unconfiguredAvatarStorage(): AvatarStorage {
  const refuse = (operation: string): never => {
    throw new ServiceUnavailableError(
      `avatar storage is not configured in this composition ('${operation}' refused)`,
    );
  };
  return {
    put: async () => refuse("put"),
    get: async () => refuse("get"),
    delete: async () => refuse("delete"),
    deleteAllForUser: async () => refuse("deleteAllForUser"),
  };
}
