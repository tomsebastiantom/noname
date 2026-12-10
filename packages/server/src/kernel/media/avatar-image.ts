import { noteSwallowed } from "../../platform/swallowed";
import { DomainError, ServiceUnavailableError, ValidationError } from "../errors/domain-error";

/**
 * Avatar image validation and re-encoding (RFC-AVATAR-STORAGE-AND-DELIVERY D8).
 *
 * An avatar upload is untrusted input and the bytes that reach storage must be bytes this server produced: an allowlist
 * checked twice (declared type and file magic), a byte ceiling, a pixel ceiling that also bounds the decoder
 * (`limitInputPixels`, so a decompression bomb is refused before it is decoded), and a re-encode that drops EXIF and
 * every other metadata block. SVG and GIF are refused outright: one is executable XML, the other is animation the
 * product does not render.
 *
 * The output is a square WebP at most `AVATAR_OUTPUT_DIMENSION` pixels, so the delivered object is bounded regardless of
 * what the source was. This lives in `kernel/` because auth needs the capability and must not import the documents
 * domain's asset pipeline to get it.
 *
 * `sharp` is loaded lazily, like the documents domain does: the dependency is declared, but a deployment whose native
 * binary is missing must boot (the rest of the API is healthy) and answer a typed 503 for an avatar write, rather than
 * crash every process at import time.
 */

/** Upload ceiling before any decoding (RFC D8: max 5 MB). */
export const AVATAR_MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

/** Largest source edge accepted, both as a metadata check and as the decoder's pixel bound (RFC D8: max 4096 px). */
export const AVATAR_MAX_SOURCE_DIMENSION = 4096;

/** Largest stored edge; the account UI renders a 56 px circle, so 512 is generous at 2x-4x. */
export const AVATAR_OUTPUT_DIMENSION = 512;

/** The one content type this module writes. */
export const AVATAR_CONTENT_TYPE = "image/webp";

export type AvatarSourceType = "image/jpeg" | "image/png" | "image/webp";

export interface PreparedAvatarImage {
  bytes: Buffer;
  contentType: typeof AVATAR_CONTENT_TYPE;
  /** Dimensions of the stored object (always square and bounded). */
  width: number;
  height: number;
}

type SharpFactory = (input?: Buffer, options?: Record<string, unknown>) => any;
type SharpModule = { default: SharpFactory };

async function loadSharp(): Promise<SharpFactory> {
  try {
    // Node caches the module; no module-scope mutable cache is needed (and the module-state gate forbids one).
    const loaded = (await import("sharp")) as unknown as SharpModule;
    return loaded.default;
  } catch (cause) {
    noteSwallowed("auth.avatar-sharp-unavailable", cause);
    throw new ServiceUnavailableError(
      "Avatar processing is unavailable: the image encoder is not installed in this deployment",
    );
  }
}

/**
 * The image type the bytes actually are, from their magic number, never from the filename or the multipart header.
 *
 * SVG and GIF are named rather than folded into "unknown" so the refusal can say what it refused; a caller that
 * uploaded an SVG is told so instead of being told its file "is not a JPEG/PNG/WebP".
 */
export function sniffImageType(
  bytes: Buffer,
): AvatarSourceType | "image/gif" | "image/svg+xml" | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }
  if (
    bytes.length >= 12 &&
    bytes.toString("ascii", 0, 4) === "RIFF" &&
    bytes.toString("ascii", 8, 12) === "WEBP"
  ) {
    return "image/webp";
  }
  if (bytes.length >= 6) {
    const header = bytes.toString("ascii", 0, 6);
    if (header === "GIF87a" || header === "GIF89a") return "image/gif";
  }
  // SVG is text: decode a bounded prefix, strip a BOM and leading whitespace/XML declaration, and look for the root.
  const prefix = bytes
    .subarray(0, 1024)
    .toString("utf8")
    .replace(/^\uFEFF/, "")
    .trimStart();
  if (/^(?:<\?xml[\s\S]*?\?>\s*)?(?:<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(prefix)) {
    return "image/svg+xml";
  }
  return null;
}

function assertSupportedDeclaration(declaredMime: string): AvatarSourceType {
  const declared = declaredMime.split(";")[0]?.trim().toLowerCase() ?? "";
  if (declared === "image/jpeg" || declared === "image/png" || declared === "image/webp") {
    return declared;
  }
  if (declared === "image/svg+xml" || declared === "image/gif") {
    throw new DomainError(
      `Unsupported avatar type "${declared}". Upload a JPEG, PNG or WebP image.`,
      "AVATAR_UNSUPPORTED_TYPE",
      415,
      { declaredMime: declared },
    );
  }
  throw new DomainError(
    "Unsupported avatar type. Upload a JPEG, PNG or WebP image.",
    "AVATAR_UNSUPPORTED_TYPE",
    415,
    { declaredMime: declared || null },
  );
}

/**
 * Validate and re-encode an upload. The returned bytes are the only bytes that may be stored.
 *
 * Every refusal is typed: 413 for the byte ceiling, 415 for a type the product does not accept (including SVG/GIF and a
 * declared/actual mismatch), 400 for unreadable or over-large dimensions, 503 when the encoder is missing. A corrupt
 * image is a client problem, not a server error, which is why the encoder's own exception is translated.
 */
export async function prepareAvatarImage(input: {
  bytes: Buffer;
  declaredMime: string;
}): Promise<PreparedAvatarImage> {
  const declared = assertSupportedDeclaration(input.declaredMime);
  const { bytes } = input;

  if (bytes.length === 0) throw new ValidationError("file", "the uploaded file is empty");
  if (bytes.length > AVATAR_MAX_UPLOAD_BYTES) {
    throw new DomainError(
      `Avatar images are limited to ${AVATAR_MAX_UPLOAD_BYTES / (1024 * 1024)} MB.`,
      "AVATAR_TOO_LARGE",
      413,
      { maxBytes: AVATAR_MAX_UPLOAD_BYTES },
    );
  }

  const actual = sniffImageType(bytes);
  if (actual === "image/svg+xml") {
    throw new DomainError(
      "SVG avatars are not accepted. Upload a JPEG, PNG or WebP image.",
      "AVATAR_UNSUPPORTED_TYPE",
      415,
      { detectedMime: actual },
    );
  }
  if (actual === "image/gif") {
    throw new DomainError(
      "GIF avatars are not accepted. Upload a JPEG, PNG or WebP image.",
      "AVATAR_UNSUPPORTED_TYPE",
      415,
      { detectedMime: actual },
    );
  }
  if (actual === null) {
    throw new DomainError(
      "The uploaded file is not a JPEG, PNG or WebP image.",
      "AVATAR_UNSUPPORTED_TYPE",
      415,
      { declaredMime: declared },
    );
  }
  if (actual !== declared) {
    // The multipart type is a claim by the browser; a mismatch is a polyglot or a broken client, never a valid upload.
    throw new DomainError(
      `The uploaded file is ${actual}, not ${declared}.`,
      "AVATAR_UNSUPPORTED_TYPE",
      415,
      { declaredMime: declared, detectedMime: actual },
    );
  }

  const sharp = await loadSharp();
  try {
    // `limitInputPixels` makes the decoder refuse an image whose pixel count could exhaust memory, before allocating it.
    const source = sharp(bytes, {
      limitInputPixels: AVATAR_MAX_SOURCE_DIMENSION * AVATAR_MAX_SOURCE_DIMENSION,
      failOn: "error",
    });
    const metadata = await source.metadata();
    const width = metadata.width ?? 0;
    const height = metadata.height ?? 0;
    if (width === 0 || height === 0) {
      throw new ValidationError("file", "the image has no readable dimensions");
    }
    if (width > AVATAR_MAX_SOURCE_DIMENSION || height > AVATAR_MAX_SOURCE_DIMENSION) {
      throw new ValidationError(
        "file",
        `images are limited to ${AVATAR_MAX_SOURCE_DIMENSION} px on each side`,
      );
    }

    // `rotate()` applies the EXIF orientation and, because nothing calls `withMetadata`, the rewritten file carries no
    // EXIF/ICC/XMP block at all. Crop to a square so the UI never letterboxes a face.
    const encoded = await sharp(bytes, {
      limitInputPixels: AVATAR_MAX_SOURCE_DIMENSION * AVATAR_MAX_SOURCE_DIMENSION,
      failOn: "error",
    })
      .rotate()
      .resize({
        width: AVATAR_OUTPUT_DIMENSION,
        height: AVATAR_OUTPUT_DIMENSION,
        fit: "cover",
        position: "attention",
      })
      .webp({ quality: 82, effort: 4 })
      .toBuffer();

    return {
      bytes: encoded,
      contentType: AVATAR_CONTENT_TYPE,
      width: AVATAR_OUTPUT_DIMENSION,
      height: AVATAR_OUTPUT_DIMENSION,
    };
  } catch (cause) {
    if (cause instanceof DomainError) throw cause;
    throw new ValidationError("file", "the image could not be read or re-encoded");
  }
}
