import { ValidationError } from "../../kernel/errors/domain-error";

/**
 * QR encoding for the share surface (RFC-FORM-003 §5.1).
 *
 * Why this is in the repo and not a dependency: a QR code for `/f/<slug>` is a fixed, small problem (byte mode, EC
 * level L, versions 1–10), and the alternative — an external chart service — would send every tenant's form URL to a
 * third party, which is worse than 250 lines of arithmetic. The generator is pure: a matrix in, an SVG string out, no
 * DOM, no canvas, no font.
 *
 * What is deliberately *not* implemented: EC levels M/Q/H, kanji/numeric/alphanumeric modes, versions above 10 and
 * micro-QR. A share URL is under 271 bytes at level L, and level L is what every phone scans in good light; the
 * refusal above the cap is named (`ValidationError`) rather than silently truncated — a QR that decodes to a shorter
 * URL would send a visitor to the wrong form.
 */

/** Versions are capped so the block table below is a known, testable set (v10-L carries 271 bytes). */
const MAX_VERSION = 10;
/** Modules of white around the symbol; scanners need it and a screenshot without it is unreliable. */
const QUIET_ZONE = 4;
/** Pixels per module in the SVG. Vector output means this is only the default `width`/`height`. */
const DEFAULT_SCALE = 4;

/** Total codewords (data + error correction) per version, index 0 = version 1. */
const TOTAL_CODEWORDS = [26, 44, 70, 100, 134, 172, 196, 242, 292, 346];
/** Error-correction codewords per block at level L. */
const ECC_PER_BLOCK = [7, 10, 15, 20, 26, 18, 20, 24, 30, 18];
/** Blocks per version at level L (v6+ split the data across blocks). */
const NUM_BLOCKS = [1, 1, 1, 1, 1, 2, 2, 2, 2, 4];
/** EC level indicator for format information: L = 01. */
const EC_LEVEL_BITS = 0b01;

/** The largest payload this encoder carries: 271 bytes (v10-L: 2192 bits − 4 mode − 16 count). */
export const MAX_QR_BYTES = 271;

const PENALTY_N1 = 3;
const PENALTY_N2 = 3;
const PENALTY_N3 = 40;
const PENALTY_N4 = 10;

/**
 * The module matrix for `text`, `[y][x]`, true = dark.
 *
 * Exported rather than kept private because the tests read it: asserting the QR's structure and decoding the payload
 * back out is the only way to test a generator without a phone in the loop.
 */
export function qrMatrix(text: string): boolean[][] {
  const bytes = new TextEncoder().encode(text);
  const version = versionFor(bytes.length);
  const size = version * 4 + 17;
  const modules: boolean[][] = Array.from({ length: size }, () =>
    new Array<boolean>(size).fill(false),
  );
  const isFunction: boolean[][] = Array.from({ length: size }, () =>
    new Array<boolean>(size).fill(false),
  );

  drawFunctionPatterns(modules, isFunction, version);
  const codewords = addErrorCorrection(encodeDataCodewords(bytes, version), version);
  drawCodewords(modules, isFunction, codewords);

  // Pick the mask with the lowest penalty. A fixed mask would still be *valid* (scanners read the format bits), but
  // the scores are what stop a dense URL from producing a symbol with large blank runs on a phone camera.
  let bestMask = 0;
  let bestPenalty = Number.POSITIVE_INFINITY;
  for (let mask = 0; mask < 8; mask += 1) {
    applyMask(modules, isFunction, mask);
    drawFormatBits(modules, isFunction, mask);
    const penalty = penaltyScore(modules);
    applyMask(modules, isFunction, mask); // XOR again to undo
    if (penalty < bestPenalty) {
      bestPenalty = penalty;
      bestMask = mask;
    }
  }
  applyMask(modules, isFunction, bestMask);
  drawFormatBits(modules, isFunction, bestMask);
  return modules;
}

/** The QR as a standalone SVG document: one white background, one path of merged horizontal runs. */
export function qrSvg(text: string, options: { scale?: number } = {}): string {
  const modules = qrMatrix(text);
  const scale = options.scale ?? DEFAULT_SCALE;
  const size = modules.length;
  const dimension = (size + QUIET_ZONE * 2) * scale;
  const segments: string[] = [];
  for (let y = 0; y < size; y += 1) {
    let x = 0;
    while (x < size) {
      if (!modules[y]![x]) {
        x += 1;
        continue;
      }
      const start = x;
      while (x < size && modules[y]![x]) x += 1;
      const width = (x - start) * scale;
      segments.push(
        `M${(start + QUIET_ZONE) * scale} ${(y + QUIET_ZONE) * scale}h${width}v${scale}h-${width}z`,
      );
    }
  }
  // No text is interpolated into the markup (the payload lives in the modules), so there is nothing to escape.
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${dimension}" height="${dimension}" viewBox="0 0 ${dimension} ${dimension}" shape-rendering="crispEdges" role="img"><rect width="${dimension}" height="${dimension}" fill="#ffffff"/><path d="${segments.join("")}" fill="#000000"/></svg>`;
}

function versionFor(byteLength: number): number {
  for (let version = 1; version <= MAX_VERSION; version += 1) {
    const countBits = version <= 9 ? 8 : 16;
    const neededBits = 4 + countBits + byteLength * 8;
    if (neededBits <= dataCodewordCount(version) * 8) return version;
  }
  throw new ValidationError(
    "url",
    `this URL is ${byteLength} bytes and does not fit a QR code (at most ${MAX_QR_BYTES}) — shorten the form slug`,
  );
}

function dataCodewordCount(version: number): number {
  return TOTAL_CODEWORDS[version - 1]! - ECC_PER_BLOCK[version - 1]! * NUM_BLOCKS[version - 1]!;
}

function setFunction(
  modules: boolean[][],
  isFunction: boolean[][],
  x: number,
  y: number,
  dark: boolean,
): void {
  if (x < 0 || y < 0 || y >= modules.length || x >= modules.length) return;
  modules[y]![x] = dark;
  isFunction[y]![x] = true;
}

function drawFunctionPatterns(
  modules: boolean[][],
  isFunction: boolean[][],
  version: number,
): void {
  const size = modules.length;
  // Timing patterns run between the finders; the zig-zag data walk steps over them.
  for (let i = 0; i < size; i += 1) {
    setFunction(modules, isFunction, 6, i, i % 2 === 0);
    setFunction(modules, isFunction, i, 6, i % 2 === 0);
  }
  drawFinder(modules, isFunction, 3, 3);
  drawFinder(modules, isFunction, size - 4, 3);
  drawFinder(modules, isFunction, 3, size - 4);

  const positions = alignmentPositions(version);
  const count = positions.length;
  for (let i = 0; i < count; i += 1) {
    for (let j = 0; j < count; j += 1) {
      // The three finder corners have no alignment pattern (the finder's separator is already there).
      if ((i === 0 && j === 0) || (i === 0 && j === count - 1) || (i === count - 1 && j === 0)) {
        continue;
      }
      drawAlignment(modules, isFunction, positions[i]!, positions[j]!);
    }
  }

  // Reserve the format areas before data placement. The real bits are drawn per mask below.
  drawFormatBits(modules, isFunction, 0);
  if (version >= 7) drawVersionBits(modules, isFunction, version);
}

function drawFinder(
  modules: boolean[][],
  isFunction: boolean[][],
  centerX: number,
  centerY: number,
): void {
  for (let dy = -4; dy <= 4; dy += 1) {
    for (let dx = -4; dx <= 4; dx += 1) {
      const distance = Math.max(Math.abs(dx), Math.abs(dy));
      // 7×7 finder (distance 0–3: dark ring, light ring, dark core) plus the 1-module separator at distance 4.
      setFunction(
        modules,
        isFunction,
        centerX + dx,
        centerY + dy,
        distance !== 2 && distance !== 4,
      );
    }
  }
}

function drawAlignment(
  modules: boolean[][],
  isFunction: boolean[][],
  centerX: number,
  centerY: number,
): void {
  for (let dy = -2; dy <= 2; dy += 1) {
    for (let dx = -2; dx <= 2; dx += 1) {
      setFunction(
        modules,
        isFunction,
        centerX + dx,
        centerY + dy,
        Math.max(Math.abs(dx), Math.abs(dy)) !== 1,
      );
    }
  }
}

/** Alignment-pattern centers per version — the spec's table, derived the same way the spec describes it. */
function alignmentPositions(version: number): number[] {
  if (version === 1) return [];
  const size = version * 4 + 17;
  const count = Math.floor(version / 7) + 2;
  const step = Math.ceil((version * 4 + 4) / (count * 2 - 2)) * 2;
  const result = [6];
  for (let position = size - 7; result.length < count; position -= step) {
    result.splice(1, 0, position);
  }
  return result;
}

function drawFormatBits(modules: boolean[][], isFunction: boolean[][], mask: number): void {
  const size = modules.length;
  const data = (EC_LEVEL_BITS << 3) | mask;
  let remainder = data;
  for (let i = 0; i < 10; i += 1) {
    remainder = (remainder << 1) ^ ((remainder >>> 9) * 0x537);
  }
  const bits = ((data << 10) | remainder) ^ 0x5412;

  // First copy: around the top-left finder.
  for (let i = 0; i <= 5; i += 1) setFunction(modules, isFunction, 8, i, bitAt(bits, i));
  setFunction(modules, isFunction, 8, 7, bitAt(bits, 6));
  setFunction(modules, isFunction, 8, 8, bitAt(bits, 7));
  setFunction(modules, isFunction, 7, 8, bitAt(bits, 8));
  for (let i = 9; i < 15; i += 1) setFunction(modules, isFunction, 14 - i, 8, bitAt(bits, i));

  // Second copy: split across the top-right and bottom-left, with the mandatory dark module below it.
  for (let i = 0; i < 8; i += 1) setFunction(modules, isFunction, size - 1 - i, 8, bitAt(bits, i));
  for (let i = 8; i < 15; i += 1) {
    setFunction(modules, isFunction, 8, size - 15 + i, bitAt(bits, i));
  }
  setFunction(modules, isFunction, 8, size - 8, true);
}

function drawVersionBits(modules: boolean[][], isFunction: boolean[][], version: number): void {
  const size = modules.length;
  let remainder = version;
  for (let i = 0; i < 12; i += 1) {
    remainder = (remainder << 1) ^ ((remainder >>> 11) * 0x1f25);
  }
  const bits = (version << 12) | remainder;
  for (let i = 0; i < 18; i += 1) {
    const dark = bitAt(bits, i);
    const a = size - 11 + (i % 3);
    const b = Math.floor(i / 3);
    setFunction(modules, isFunction, a, b, dark);
    setFunction(modules, isFunction, b, a, dark);
  }
}

function bitAt(value: number, index: number): boolean {
  return ((value >>> index) & 1) !== 0;
}

/** Mode + length + payload + terminator + pad, as data codewords. */
function encodeDataCodewords(bytes: Uint8Array, version: number): number[] {
  const capacityBits = dataCodewordCount(version) * 8;
  const bits: number[] = [];
  const push = (value: number, length: number): void => {
    for (let i = length - 1; i >= 0; i -= 1) bits.push((value >>> i) & 1);
  };
  push(0b0100, 4); // byte mode
  push(bytes.length, version <= 9 ? 8 : 16);
  for (const byte of bytes) push(byte, 8);
  for (let i = 0; i < 4 && bits.length < capacityBits; i += 1) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const codewords: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    let value = 0;
    for (let j = 0; j < 8; j += 1) value = (value << 1) | bits[i + j]!;
    codewords.push(value);
  }
  // Alternating pad codewords, exactly as the spec prescribes (0xEC then 0x11).
  let pad = 0xec;
  while (codewords.length < capacityBits / 8) {
    codewords.push(pad);
    pad ^= 0xec ^ 0x11;
  }
  return codewords;
}

/** Splits the data into blocks, appends Reed–Solomon codewords per block, and interleaves. */
function addErrorCorrection(dataCodewords: number[], version: number): number[] {
  const blockCount = NUM_BLOCKS[version - 1]!;
  const eccLength = ECC_PER_BLOCK[version - 1]!;
  const total = TOTAL_CODEWORDS[version - 1]!;
  const shortBlockCount = blockCount - (total % blockCount);
  const shortBlockLength = Math.floor(total / blockCount);
  const shortDataLength = shortBlockLength - eccLength;
  const divisor = reedSolomonDivisor(eccLength);

  const dataBlocks: number[][] = [];
  const eccBlocks: number[][] = [];
  let offset = 0;
  for (let i = 0; i < blockCount; i += 1) {
    const length = shortDataLength + (i < shortBlockCount ? 0 : 1);
    const block = dataCodewords.slice(offset, offset + length);
    offset += length;
    dataBlocks.push(block);
    eccBlocks.push([...reedSolomonRemainder(Uint8Array.from(block), divisor)]);
  }

  const result: number[] = [];
  for (let i = 0; i <= shortDataLength; i += 1) {
    for (let block = 0; block < blockCount; block += 1) {
      const value = dataBlocks[block]![i];
      if (value !== undefined) result.push(value);
    }
  }
  for (let i = 0; i < eccLength; i += 1) {
    for (let block = 0; block < blockCount; block += 1) result.push(eccBlocks[block]![i]!);
  }
  return result;
}

/** GF(2^8) multiply with the QR primitive polynomial 0x11D. */
function gfMultiply(x: number, y: number): number {
  let z = 0;
  for (let i = 7; i >= 0; i -= 1) {
    z = (z << 1) ^ ((z >>> 7) * 0x11d);
    z ^= ((y >>> i) & 1) * x;
  }
  return z & 0xff;
}

/** The generator polynomial for `degree` error-correction codewords, highest term first. */
function reedSolomonDivisor(degree: number): Uint8Array {
  const result = new Uint8Array(degree);
  result[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i += 1) {
    for (let j = 0; j < result.length; j += 1) {
      result[j] = gfMultiply(result[j]!, root);
      if (j + 1 < result.length) result[j]! ^= result[j + 1]!;
    }
    root = gfMultiply(root, 0x02);
  }
  return result;
}

function reedSolomonRemainder(data: Uint8Array, divisor: Uint8Array): Uint8Array {
  const result = new Uint8Array(divisor.length);
  for (const byte of data) {
    const factor = byte ^ result[0]!;
    result.copyWithin(0, 1);
    result[result.length - 1] = 0;
    for (let i = 0; i < result.length; i += 1) {
      result[i]! ^= gfMultiply(divisor[i]!, factor);
    }
  }
  return result;
}

/** The two-column zig-zag placement, bottom-right first, stepping over every function module. */
function drawCodewords(modules: boolean[][], isFunction: boolean[][], codewords: number[]): void {
  const size = modules.length;
  let bit = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    // Column 6 is the vertical timing pattern; the pair skips it (5,4) and carries on.
    if (right === 6) right = 5;
    for (let vertical = 0; vertical < size; vertical += 1) {
      for (let column = 0; column < 2; column += 1) {
        const x = right - column;
        const upward = ((right + 1) & 2) === 0;
        const y = upward ? size - 1 - vertical : vertical;
        if (!isFunction[y]![x] && bit < codewords.length * 8) {
          modules[y]![x] = bitAt(codewords[bit >>> 3]!, 7 - (bit & 7));
          bit += 1;
        }
      }
    }
  }
}

function maskBit(mask: number, x: number, y: number): boolean {
  switch (mask) {
    case 0:
      return (x + y) % 2 === 0;
    case 1:
      return y % 2 === 0;
    case 2:
      return x % 3 === 0;
    case 3:
      return (x + y) % 3 === 0;
    case 4:
      return (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0;
    case 5:
      return ((x * y) % 2) + ((x * y) % 3) === 0;
    case 6:
      return (((x * y) % 2) + ((x * y) % 3)) % 2 === 0;
    default:
      return (((x + y) % 2) + ((x * y) % 3)) % 2 === 0;
  }
}

function applyMask(modules: boolean[][], isFunction: boolean[][], mask: number): void {
  const size = modules.length;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      if (!isFunction[y]![x] && maskBit(mask, x, y)) modules[y]![x] = !modules[y]![x];
    }
  }
}

/** The spec's four penalty rules; the mask with the lowest total wins. */
function penaltyScore(modules: boolean[][]): number {
  const size = modules.length;
  let score = 0;

  // N1 (runs of 5+) and N3 (finder-like 1:1:3:1:1 beside four light modules), rows then columns.
  for (let y = 0; y < size; y += 1) {
    score += linePenalty((index) => modules[y]![index]!, size);
  }
  for (let x = 0; x < size; x += 1) {
    score += linePenalty((index) => modules[index]![x]!, size);
  }

  // N2: every 2×2 block of one colour.
  for (let y = 0; y < size - 1; y += 1) {
    for (let x = 0; x < size - 1; x += 1) {
      const value = modules[y]![x]!;
      if (
        modules[y]![x + 1] === value &&
        modules[y + 1]![x] === value &&
        modules[y + 1]![x + 1] === value
      ) {
        score += PENALTY_N2;
      }
    }
  }

  // N4: deviation from a 50/50 dark ratio.
  let dark = 0;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) if (modules[y]![x]) dark += 1;
  }
  const total = size * size;
  const deviation = Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1;
  score += Math.max(deviation, 0) * PENALTY_N4;
  return score;
}

const FINDER_LIKE_A = [true, false, true, true, true, false, true, false, false, false, false];
const FINDER_LIKE_B = [false, false, false, false, true, false, true, true, true, false, true];

function linePenalty(moduleAt: (index: number) => boolean, size: number): number {
  let score = 0;
  let runLength = 1;
  for (let i = 1; i < size; i += 1) {
    if (moduleAt(i) === moduleAt(i - 1)) {
      runLength += 1;
    } else {
      if (runLength >= 5) score += PENALTY_N1 + (runLength - 5);
      runLength = 1;
    }
  }
  if (runLength >= 5) score += PENALTY_N1 + (runLength - 5);

  for (let start = 0; start + 11 <= size; start += 1) {
    let matchesA = true;
    let matchesB = true;
    for (let i = 0; i < 11; i += 1) {
      const value = moduleAt(start + i);
      if (value !== FINDER_LIKE_A[i]) matchesA = false;
      if (value !== FINDER_LIKE_B[i]) matchesB = false;
      if (!matchesA && !matchesB) break;
    }
    if (matchesA || matchesB) score += PENALTY_N3;
  }
  return score;
}
