import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { DomainError, ValidationError } from "../errors/domain-error";
import {
  AVATAR_MAX_SOURCE_DIMENSION,
  AVATAR_MAX_UPLOAD_BYTES,
  AVATAR_OUTPUT_DIMENSION,
  prepareAvatarImage,
  sniffImageType,
} from "./avatar-image";

/**
 * Avatar upload validation (RFC-AVATAR-STORAGE-AND-DELIVERY D8).
 *
 * The property these tests exist for is that the bytes which reach storage are not the bytes the client sent: the module
 * decides by file magic, refuses SVG/GIF, caps size and pixels, and re-encodes to a bounded square WebP with no metadata.
 * Real encoders are used (sharp both makes the fixtures and reads the output) so the checks are against actual image
 * files, not hand-written headers.
 */

async function image(
  format: "jpeg" | "png" | "webp",
  width: number,
  height: number,
  options: { exif?: boolean } = {},
): Promise<Buffer> {
  const base = sharp({
    create: { width, height, channels: 3, background: { r: 30, g: 120, b: 200 } },
  });
  const withMetadata = options.exif
    ? base.withMetadata({ exif: { IFD0: { Copyright: "L60-test-only" } } })
    : base;
  return withMetadata.toFormat(format).toBuffer();
}

function errorCode(error: unknown): string | null {
  return error instanceof DomainError ? error.code : null;
}

describe("sniffImageType", () => {
  it("names the supported and the explicitly refused formats by magic number", async () => {
    expect(sniffImageType(await image("jpeg", 4, 4))).toBe("image/jpeg");
    expect(sniffImageType(await image("png", 4, 4))).toBe("image/png");
    expect(sniffImageType(await image("webp", 4, 4))).toBe("image/webp");
    expect(sniffImageType(Buffer.from("GIF89a\x01\x00\x01\x00", "latin1"))).toBe("image/gif");
  });

  it("recognises SVG text with a prolog, a comment or a byte-order mark", () => {
    expect(sniffImageType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBe(
      "image/svg+xml",
    );
    expect(
      sniffImageType(
        Buffer.from('<?xml version="1.0"?>\n<!-- x -->\n<svg xmlns="http://www.w3.org/2000/svg"/>'),
      ),
    ).toBe("image/svg+xml");
    expect(sniffImageType(Buffer.from('\uFEFF  <svg viewBox="0 0 1 1"/>'))).toBe("image/svg+xml");
  });

  it("answers null for bytes that are not an image at all", () => {
    expect(sniffImageType(Buffer.from("hello"))).toBeNull();
    expect(sniffImageType(Buffer.alloc(0))).toBeNull();
  });
});

describe("prepareAvatarImage: accepted formats are re-encoded", () => {
  it.each(["jpeg", "png", "webp"] as const)(
    "rewrites a %s to a bounded square WebP",
    async (format) => {
      const source = await image(format, 1200, 800);
      const prepared = await prepareAvatarImage({ bytes: source, declaredMime: `image/${format}` });

      expect(prepared.contentType).toBe("image/webp");
      expect(prepared.width).toBe(AVATAR_OUTPUT_DIMENSION);
      expect(prepared.height).toBe(AVATAR_OUTPUT_DIMENSION);
      // The stored object is a WebP, whatever the upload was.
      expect(sniffImageType(prepared.bytes)).toBe("image/webp");
      const metadata = await sharp(prepared.bytes).metadata();
      expect(metadata.format).toBe("webp");
      expect(metadata.width).toBe(AVATAR_OUTPUT_DIMENSION);
      expect(metadata.height).toBe(AVATAR_OUTPUT_DIMENSION);
      // The output is a different file from the input: this is a re-encode, not a passthrough.
      expect(prepared.bytes.equals(source)).toBe(false);
    },
  );

  it("strips EXIF metadata from the stored bytes", async () => {
    const source = await image("jpeg", 300, 300, { exif: true });
    expect((await sharp(source).metadata()).exif).toBeDefined();

    const prepared = await prepareAvatarImage({
      bytes: source,
      declaredMime: "image/jpeg",
    });

    const metadata = await sharp(prepared.bytes).metadata();
    expect(metadata.exif).toBeUndefined();
    expect(metadata.orientation).toBeUndefined();
  });

  it("accepts a declared type with parameters (multipart quirks) and a small image", async () => {
    const source = await image("png", 32, 32);
    await expect(
      prepareAvatarImage({ bytes: source, declaredMime: "image/png; charset=binary" }),
    ).resolves.toMatchObject({ contentType: "image/webp" });
  });
});

describe("prepareAvatarImage: refusals are typed", () => {
  it("refuses SVG with 415 and says what it refused", async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>');
    await expect(
      prepareAvatarImage({ bytes: svg, declaredMime: "image/svg+xml" }),
    ).rejects.toSatisfy((error) => errorCode(error) === "AVATAR_UNSUPPORTED_TYPE");
    await expect(prepareAvatarImage({ bytes: svg, declaredMime: "image/svg+xml" })).rejects.toThrow(
      /SVG/i,
    );
  });

  it("refuses an SVG that claims to be a PNG (content check, not the header)", async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>');
    await expect(prepareAvatarImage({ bytes: svg, declaredMime: "image/png" })).rejects.toSatisfy(
      (error) => errorCode(error) === "AVATAR_UNSUPPORTED_TYPE",
    );
  });

  it("refuses GIF", async () => {
    const gif = Buffer.from("GIF89a\x01\x00\x01\x00\x00\x00\x00;", "latin1");
    await expect(prepareAvatarImage({ bytes: gif, declaredMime: "image/gif" })).rejects.toSatisfy(
      (error) => errorCode(error) === "AVATAR_UNSUPPORTED_TYPE",
    );
  });

  it("refuses bytes that are not an image", async () => {
    await expect(
      prepareAvatarImage({ bytes: Buffer.from("not an image"), declaredMime: "image/png" }),
    ).rejects.toSatisfy((error) => errorCode(error) === "AVATAR_UNSUPPORTED_TYPE");
  });

  it("refuses a declared/actual type mismatch", async () => {
    const png = await image("png", 8, 8);
    await expect(prepareAvatarImage({ bytes: png, declaredMime: "image/jpeg" })).rejects.toThrow(
      /image\/png/,
    );
  });

  it("refuses an empty upload", async () => {
    await expect(
      prepareAvatarImage({ bytes: Buffer.alloc(0), declaredMime: "image/png" }),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it("refuses more than 5 MB before decoding", async () => {
    const oversized = Buffer.alloc(AVATAR_MAX_UPLOAD_BYTES + 1, 0xff);
    await expect(
      prepareAvatarImage({ bytes: oversized, declaredMime: "image/jpeg" }),
    ).rejects.toSatisfy((error) => errorCode(error) === "AVATAR_TOO_LARGE");
  });

  it("refuses an image wider than 4096 px", async () => {
    const wide = await image("png", AVATAR_MAX_SOURCE_DIMENSION + 1, 8);
    await expect(
      prepareAvatarImage({ bytes: wide, declaredMime: "image/png" }),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it("refuses corrupt bytes that pass the magic check", async () => {
    // A PNG signature followed by garbage: the sniffer accepts it, the decoder must not.
    const corrupt = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(64, 0x41),
    ]);
    await expect(
      prepareAvatarImage({ bytes: corrupt, declaredMime: "image/png" }),
    ).rejects.toBeInstanceOf(ValidationError);
  });
});
