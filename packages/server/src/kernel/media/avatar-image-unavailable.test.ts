import { describe, expect, it, vi } from "vitest";
import { ServiceUnavailableError } from "../errors/domain-error";

/**
 * The encoder is a declared dependency, but a deployment can still be missing its native binary. This file proves the
 * module answers a typed 503 instead of failing at import time, so the rest of the API boots and only an avatar write is
 * refused. The mock makes `import("sharp")` reject, which is what a missing binary looks like from this module.
 */
vi.mock("sharp", () => {
  throw new Error("Cannot find module 'sharp'");
});

const { prepareAvatarImage } = await import("./avatar-image");

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(64, 0x00),
]);

describe("prepareAvatarImage when sharp cannot load", () => {
  it("answers a typed 503 for a valid upload instead of throwing at import", async () => {
    await expect(prepareAvatarImage({ bytes: PNG, declaredMime: "image/png" })).rejects.toSatisfy(
      (error) =>
        error instanceof ServiceUnavailableError &&
        /image encoder is not installed/.test(error.message),
    );
  });

  it("still refuses bad input with the cheap typed errors, before it needs the encoder", async () => {
    await expect(
      prepareAvatarImage({
        bytes: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'),
        declaredMime: "image/png",
      }),
    ).rejects.toMatchObject({ code: "AVATAR_UNSUPPORTED_TYPE", httpStatus: 415 });
  });
});
