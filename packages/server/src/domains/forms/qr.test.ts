import { describe, expect, it } from "vitest";
import { ValidationError } from "../../kernel/errors/domain-error";
import { MAX_QR_BYTES, qrMatrix, qrSvg } from "./qr";

/**
 * The QR generator (RFC-FORM-003 §5.1) has no phone in the loop here, so the tests read the symbol back:
 *
 * - the *structure* a scanner locks onto first (finder patterns, timing, the dark module, both format copies);
 * - the *payload*, decoded from the modules with an independent reader (own function-module map, own de-interleave);
 * - the *error correction*, as the Reed–Solomon property a scanner relies on: every block's codeword polynomial must
 *   vanish at the generator's roots.
 *
 * What this does not prove: that a particular camera in particular light decodes it. That belongs to the live walk,
 * which scans the printed QR — the lane records the limit rather than claiming it.
 */

const TOTAL_CODEWORDS = [26, 44, 70, 100, 134, 172, 196, 242, 292, 346];
const ECC_PER_BLOCK = [7, 10, 15, 20, 26, 18, 20, 24, 30, 18];
const NUM_BLOCKS = [1, 1, 1, 1, 1, 2, 2, 2, 2, 4];

describe("qrMatrix", () => {
  const url = "https://yogastore.example/f/spring-intake";

  it("draws the three finder patterns, the timing rows and the mandatory dark module", () => {
    const modules = qrMatrix(url);
    const size = modules.length;
    expect((size - 17) % 4).toBe(0);

    for (const [cx, cy] of [
      [3, 3],
      [size - 4, 3],
      [3, size - 4],
    ] as const) {
      // The 7×7 finder's outer ring is dark, its inner ring light, and its 3×3 core dark.
      expect(modules[cy - 3]![cx - 3]).toBe(true);
      expect(modules[cy - 3]![cx]).toBe(true);
      expect(modules[cy - 3]![cx + 3]).toBe(true);
      expect(modules[cy - 2]![cx - 2]).toBe(false);
      expect(modules[cy]![cx]).toBe(true);
      // Separator: the row just outside the finder is light.
      expect(modules[cy - 4]?.[cx] ?? false).toBe(false);
    }

    // Timing patterns alternate, starting dark at index 6.
    for (let i = 8; i < size - 8; i += 1) {
      expect(modules[6]![i]).toBe(i % 2 === 0);
      expect(modules[i]![6]).toBe(i % 2 === 0);
    }

    // The dark module lives below the second format copy, always dark.
    expect(modules[size - 8]![8]).toBe(true);
  });

  it("writes the same format information in both copies, and the BCH code is valid", () => {
    const modules = qrMatrix(url);
    const size = modules.length;

    let first = 0;
    for (let i = 0; i <= 5; i += 1) if (modules[i]![8]) first |= 1 << i;
    if (modules[7]![8]) first |= 1 << 6;
    if (modules[8]![8]) first |= 1 << 7;
    if (modules[8]![7]) first |= 1 << 8;
    for (let i = 9; i < 15; i += 1) if (modules[8]![14 - i]) first |= 1 << i;

    let second = 0;
    for (let i = 0; i < 8; i += 1) if (modules[8]![size - 1 - i]) second |= 1 << i;
    for (let i = 8; i < 15; i += 1) if (modules[size - 15 + i]![8]) second |= 1 << i;

    expect(second).toBe(first);
    // Undo the format mask, then the 15-bit word must be divisible by the BCH generator 0x537.
    const unmasked = first ^ 0x5412;
    let remainder = unmasked;
    for (let i = 14; i >= 10; i -= 1) {
      if ((remainder >>> i) & 1) remainder ^= 0x537 << (i - 10);
    }
    expect(remainder).toBe(0);
    // Level L (indicator 01) is what the encoder pins.
    expect((unmasked >>> 13) & 0b11).toBe(0b01);
  });

  it("round-trips the payload through an independent reader", () => {
    for (const text of [
      "https://yogastore.example/f/spring-intake?mode=embed",
      "https://example.test/f/a",
      "https://forms.example.com/f/summer-camp-application?mode=popup",
      // 141 bytes: version 7 and up split the data across two blocks, so the reader has to de-interleave.
      `https://example.test/f/${"a".repeat(120)}`,
      // 213 bytes: version 9, still two blocks, near the top of the range the encoder carries.
      `https://example.test/f/${"b".repeat(192)}`,
      // Exactly the cap: version 10 is the one version whose blocks are unequal (two short, two long), so this is
      // the only payload that exercises the interleave's padding skip.
      "c".repeat(MAX_QR_BYTES),
    ]) {
      expect(decodeQr(text)).toBe(text);
    }
  });

  it("bumps the version with the payload instead of overflowing", () => {
    const small = qrMatrix("https://example.test/f/a"); // 26 bytes → v2
    expect(small.length).toBe(25);
    const larger = qrMatrix("x".repeat(60)); // 4+8+480 bits → v4
    expect(larger.length).toBe(33);
    const full = qrMatrix("y".repeat(MAX_QR_BYTES)); // exactly the cap → v10
    expect(full.length).toBe(57);
  });

  it("refuses a payload past the cap instead of truncating it", () => {
    expect(() => qrMatrix("z".repeat(MAX_QR_BYTES + 1))).toThrow(ValidationError);
  });
});

describe("qrSvg", () => {
  it("is a standalone SVG document with a white field and one dark path", () => {
    const svg = qrSvg("https://example.test/f/spring-intake");
    expect(svg.startsWith("<svg ")).toBe(true);
    expect(svg).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(svg).toContain('fill="#ffffff"');
    expect(svg).toContain('<path d="M');
    expect(svg).toContain('shape-rendering="crispEdges"');
    expect(svg).not.toContain("<script");
    // Quiet zone: the width/height include 4 modules of margin on each side.
    const size = qrMatrix("https://example.test/f/spring-intake").length;
    expect(svg).toContain(`width="${(size + 8) * 4}"`);
    expect(svg).toContain(`viewBox="0 0 ${(size + 8) * 4} ${(size + 8) * 4}"`);
  });
});

// ---------------------------------------------------------------------------
// An independent reader: spec coordinates, own de-interleave, own RS check.
// ---------------------------------------------------------------------------

function decodeQr(text: string): string {
  const modules = qrMatrix(text);
  const size = modules.length;
  const version = (size - 17) / 4;
  const mask = formatMask(modules);
  const isFunction = functionModules(size, version);

  const bits: number[] = [];
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vertical = 0; vertical < size; vertical += 1) {
      for (let column = 0; column < 2; column += 1) {
        const x = right - column;
        const upward = ((right + 1) & 2) === 0;
        const y = upward ? size - 1 - vertical : vertical;
        if (isFunction[y]![x]) continue;
        const value = modules[y]![x]!;
        bits.push(maskedBit(mask, x, y) ? (value ? 0 : 1) : value ? 1 : 0);
      }
    }
  }

  const codewords: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) {
    let value = 0;
    for (let j = 0; j < 8; j += 1) value = (value << 1) | bits[i + j]!;
    codewords.push(value);
  }

  const blocks = deInterleave(codewords, version);
  // Reed–Solomon property: each block (data + ecc) must vanish at α^0 … α^(eccLength-1).
  for (const block of blocks) {
    for (let root = 0; root < ECC_PER_BLOCK[version - 1]!; root += 1) {
      const alpha = EXP[root]!;
      let acc = 0;
      for (const coefficient of block) acc = gfMultiply(acc, alpha) ^ coefficient;
      expect(acc).toBe(0);
    }
  }

  const data = blocks.flatMap((block) =>
    block.slice(0, block.length - ECC_PER_BLOCK[version - 1]!),
  );
  const dataBits: number[] = [];
  for (const codeword of data) {
    for (let i = 7; i >= 0; i -= 1) dataBits.push((codeword >>> i) & 1);
  }
  const take = (length: number): number => {
    let value = 0;
    for (let i = 0; i < length; i += 1) value = (value << 1) | (dataBits.shift() ?? 0);
    return value;
  };
  expect(take(4)).toBe(0b0100); // byte mode
  const length = take(version <= 9 ? 8 : 16);
  const bytes = Array.from({ length }, () => take(8));
  return new TextDecoder().decode(Uint8Array.from(bytes));
}

function formatMask(modules: boolean[][]): number {
  let bits = 0;
  for (let i = 0; i <= 5; i += 1) if (modules[i]![8]) bits |= 1 << i;
  if (modules[7]![8]) bits |= 1 << 6;
  if (modules[8]![8]) bits |= 1 << 7;
  if (modules[8]![7]) bits |= 1 << 8;
  for (let i = 9; i < 15; i += 1) if (modules[8]![14 - i]) bits |= 1 << i;
  // The 15-bit word is BCH data (5 bits) + check (10 bits): the mask is in the data half, not the low bits.
  return ((bits ^ 0x5412) >>> 10) & 0b111;
}

function maskedBit(mask: number, x: number, y: number): boolean {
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

/** Function-module positions, written from the spec's coordinates rather than from the encoder's drawing code. */
function functionModules(size: number, version: number): boolean[][] {
  const map: boolean[][] = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const mark = (x: number, y: number): void => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    map[y]![x] = true;
  };
  for (const [cx, cy] of [
    [3, 3],
    [size - 4, 3],
    [3, size - 4],
  ] as const) {
    for (let dy = -4; dy <= 4; dy += 1) for (let dx = -4; dx <= 4; dx += 1) mark(cx + dx, cy + dy);
  }
  for (let i = 0; i < size; i += 1) {
    mark(6, i);
    mark(i, 6);
  }
  for (const [cx, cy] of alignmentCenters(version, size)) {
    for (let dy = -2; dy <= 2; dy += 1) for (let dx = -2; dx <= 2; dx += 1) mark(cx + dx, cy + dy);
  }
  // Format information: the strip along the top-left finder and the two split copies.
  for (let i = 0; i <= 8; i += 1) {
    mark(8, i);
    mark(i, 8);
  }
  for (let i = 0; i < 8; i += 1) mark(size - 1 - i, 8);
  for (let i = 0; i < 8; i += 1) mark(8, size - 1 - i);
  if (version >= 7) {
    for (let i = 0; i < 6; i += 1) {
      for (let j = 0; j < 3; j += 1) {
        mark(size - 11 + j, i);
        mark(i, size - 11 + j);
      }
    }
  }
  return map;
}

function alignmentCenters(version: number, size: number): Array<[number, number]> {
  if (version === 1) return [];
  const count = Math.floor(version / 7) + 2;
  const step = Math.ceil((version * 4 + 4) / (count * 2 - 2)) * 2;
  const positions = [6];
  for (let position = size - 7; positions.length < count; position -= step) {
    positions.splice(1, 0, position);
  }
  const centers: Array<[number, number]> = [];
  for (let i = 0; i < positions.length; i += 1) {
    for (let j = 0; j < positions.length; j += 1) {
      // The three combinations nearest the finder patterns carry no alignment pattern.
      if (
        (i === 0 && j === 0) ||
        (i === 0 && j === positions.length - 1) ||
        (i === positions.length - 1 && j === 0)
      ) {
        continue;
      }
      centers.push([positions[j]!, positions[i]!]);
    }
  }
  return centers;
}

/** Split the interleaved stream back into blocks (data codewords first, then ecc). */
function deInterleave(codewords: number[], version: number): number[][] {
  const blockCount = NUM_BLOCKS[version - 1]!;
  const eccLength = ECC_PER_BLOCK[version - 1]!;
  const total = TOTAL_CODEWORDS[version - 1]!;
  const shortBlocks = blockCount - (total % blockCount);
  const shortDataLength = Math.floor(total / blockCount) - eccLength;
  const data: number[][] = Array.from({ length: blockCount }, () => []);
  const ecc: number[][] = Array.from({ length: blockCount }, () => []);
  let index = 0;
  for (let i = 0; i <= shortDataLength; i += 1) {
    for (let block = 0; block < blockCount; block += 1) {
      const length = shortDataLength + (block < shortBlocks ? 0 : 1);
      if (i < length) data[block]!.push(codewords[index++]!);
    }
  }
  for (let i = 0; i < eccLength; i += 1) {
    for (let block = 0; block < blockCount; block += 1) ecc[block]!.push(codewords[index++]!);
  }
  return data.map((block, index) => [...block, ...ecc[index]!]);
}

const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
{
  let value = 1;
  for (let i = 0; i < 255; i += 1) {
    EXP[i] = value;
    LOG[value] = i;
    value <<= 1;
    if (value & 0x100) value ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) EXP[i] = EXP[i - 255]!;
}

function gfMultiply(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return EXP[LOG[a]! + LOG[b]!]!;
}
