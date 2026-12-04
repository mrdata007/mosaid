// Minimal zero-dependency QR Code encoder (ISO/IEC 18004, byte mode, EC level L, Versions 1..10)
// producing an SVG path for company upload link QR codes (/d/<token>, ~120 chars fits Version 6-L).
// Zero external npm packages.

const EC_TABLE: ReadonlyArray<{ ver: number; totalCw: number; ecPerBlock: number; blocks: number; align: readonly number[] }> = [
  { ver: 1, totalCw: 26, ecPerBlock: 7, blocks: 1, align: [] },
  { ver: 2, totalCw: 44, ecPerBlock: 10, blocks: 1, align: [6, 18] },
  { ver: 3, totalCw: 70, ecPerBlock: 15, blocks: 1, align: [6, 22] },
  { ver: 4, totalCw: 100, ecPerBlock: 20, blocks: 1, align: [6, 26] },
  { ver: 5, totalCw: 134, ecPerBlock: 26, blocks: 1, align: [6, 30] },
  { ver: 6, totalCw: 172, ecPerBlock: 18, blocks: 2, align: [6, 34] },
  { ver: 7, totalCw: 196, ecPerBlock: 20, blocks: 2, align: [6, 22, 38] },
  { ver: 8, totalCw: 242, ecPerBlock: 24, blocks: 2, align: [6, 24, 42] },
  { ver: 9, totalCw: 292, ecPerBlock: 30, blocks: 2, align: [6, 26, 46] },
  { ver: 10, totalCw: 346, ecPerBlock: 18, blocks: 4, align: [6, 28, 50] },
];

// GF(256) with primitive polynomial 0x11d
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255]!;
}

function gfMul(a: number, b: number): number {
  return a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a]! + GF_LOG[b]!]!;
}

function rsGenerator(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const root = GF_EXP[i]!;
    for (let j = 0; j < poly.length; j++) {
      next[j] = next[j]! ^ poly[j]!;
      next[j + 1] = next[j + 1]! ^ gfMul(poly[j]!, root);
    }
    poly = next;
  }
  return poly;
}

function rsEncode(data: Uint8Array, ecLen: number): Uint8Array {
  const gen = rsGenerator(ecLen);
  const rem = new Uint8Array(ecLen);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i]! ^ rem[0]!;
    for (let j = 0; j < ecLen - 1; j++) rem[j] = rem[j + 1]!;
    rem[ecLen - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecLen; j++) rem[j] = rem[j]! ^ gfMul(gen[j + 1]!, factor);
    }
  }
  return rem;
}

function bchFormat(mask: number): number {
  // EC level L = 01
  const data = (0b01 << 3) | mask;
  let rem = data << 10;
  const poly = 0b10100110111;
  for (let i = 14; i >= 10; i--) {
    if ((rem >> i) & 1) rem ^= poly << (i - 10);
  }
  return ((data << 10) | rem) ^ 0b101010000010010;
}

function bchVersion(ver: number): number {
  let rem = ver << 12;
  const poly = 0b1111100100101;
  for (let i = 17; i >= 12; i--) {
    if ((rem >> i) & 1) rem ^= poly << (i - 12);
  }
  return (ver << 12) | rem;
}

export interface QrMatrix {
  size: number;
  modules: boolean[][];
}

export function encodeQr(text: string): QrMatrix {
  const bytes = new TextEncoder().encode(text);
  const spec = EC_TABLE.find((e) => {
    const dataCw = e.totalCw - e.ecPerBlock * e.blocks;
    const lenBits = e.ver >= 10 ? 16 : 8;
    const capBytes = Math.floor((dataCw * 8 - 4 - lenBits) / 8);
    return bytes.length <= capBytes;
  });
  if (!spec) throw new Error('qr_text_too_long');

  const dataCw = spec.totalCw - spec.ecPerBlock * spec.blocks;
  const bits: number[] = [];
  const push = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
  };
  push(0b0100, 4); // byte mode
  push(bytes.length, spec.ver >= 10 ? 16 : 8);
  for (const b of bytes) push(b, 8);
  push(0, Math.min(4, dataCw * 8 - bits.length));
  while (bits.length % 8 !== 0) bits.push(0);
  const padBytes = [0xec, 0x11];
  let pi = 0;
  while (bits.length < dataCw * 8) push(padBytes[pi++ & 1]!, 8);

  const codewords = new Uint8Array(dataCw);
  for (let i = 0; i < dataCw; i++) {
    let v = 0;
    for (let b = 0; b < 8; b++) v = (v << 1) | bits[i * 8 + b]!;
    codewords[i] = v;
  }

  // Split into equal or +1 blocks and interleave
  const shortLen = Math.floor(dataCw / spec.blocks);
  const numLong = dataCw % spec.blocks;
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let off = 0;
  for (let b = 0; b < spec.blocks; b++) {
    const len = shortLen + (b >= spec.blocks - numLong ? 1 : 0);
    const blk = codewords.subarray(off, off + len);
    off += len;
    dataBlocks.push(blk);
    ecBlocks.push(rsEncode(blk, spec.ecPerBlock));
  }

  const stream: number[] = [];
  const maxDataLen = shortLen + (numLong > 0 ? 1 : 0);
  for (let i = 0; i < maxDataLen; i++) {
    for (const blk of dataBlocks) if (i < blk.length) stream.push(blk[i]!);
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (const blk of ecBlocks) stream.push(blk[i]!);
  }

  const size = 17 + spec.ver * 4;
  const grid: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  const reserved: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  const setFn = (r: number, c: number, dark: boolean) => {
    if (r >= 0 && r < size && c >= 0 && c < size) {
      grid[r]![c] = dark;
      reserved[r]![c] = true;
    }
  };

  // Finder patterns + separators
  for (const [fr, fc] of [[0, 0], [0, size - 7], [size - 7, 0]] as const) {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = fr + dr;
        const c = fc + dc;
        if (r < 0 || r >= size || c < 0 || c >= size) continue;
        const inFinder = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const dark = inFinder && (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
        setFn(r, c, dark);
      }
    }
  }

  // Alignment patterns
  for (const ar of spec.align) {
    for (const ac of spec.align) {
      if (reserved[ar]![ac]) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
          setFn(ar + dr, ac + dc, dark);
        }
      }
    }
  }

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    if (!reserved[6]![i]) setFn(6, i, i % 2 === 0);
    if (!reserved[i]![6]) setFn(i, 6, i % 2 === 0);
  }

  // Dark module + format reservation
  setFn(size - 8, 8, true);
  for (let i = 0; i <= 8; i++) {
    if (!reserved[8]![i]) setFn(8, i, false);
    if (!reserved[i]![8]) setFn(i, 8, false);
  }
  for (let i = size - 8; i < size; i++) {
    if (!reserved[8]![i]) setFn(8, i, false);
    if (!reserved[i]![8]) setFn(i, 8, false);
  }

  // Version info for >= 7
  if (spec.ver >= 7) {
    const vBits = bchVersion(spec.ver);
    for (let i = 0; i < 18; i++) {
      const dark = ((vBits >> i) & 1) === 1;
      const r = Math.floor(i / 3);
      const c = size - 11 + (i % 3);
      setFn(r, c, dark);
      setFn(c, r, dark);
    }
  }

  // Place data bits with mask 0 ((r + c) % 2 === 0)
  const mask = 0;
  let bitIdx = 0;
  const totalBits = stream.length * 8;
  let upward = true;
  for (let col = size - 1; col >= 1; col -= 2) {
    if (col === 6) col = 5;
    for (let i = 0; i < size; i++) {
      const r = upward ? size - 1 - i : i;
      for (let dx = 0; dx < 2; dx++) {
        const c = col - dx;
        if (reserved[r]![c]) continue;
        const rawBit = bitIdx < totalBits ? ((stream[bitIdx >> 3]! >> (7 - (bitIdx & 7))) & 1) === 1 : false;
        bitIdx++;
        grid[r]![c] = (r + c) % 2 === 0 ? !rawBit : rawBit;
      }
    }
    upward = !upward;
  }

  // Write format info
  const fmt = bchFormat(mask);
  const fCoords1: [number, number][] = [
    [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
    [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8],
  ];
  const fCoords2: [number, number][] = [
    [size - 1, 8], [size - 2, 8], [size - 3, 8], [size - 4, 8], [size - 5, 8], [size - 6, 8], [size - 7, 8],
    [8, size - 8], [8, size - 7], [8, size - 6], [8, size - 5], [8, size - 4], [8, size - 3], [8, size - 2], [8, size - 1],
  ];
  for (let i = 0; i < 15; i++) {
    const dark = ((fmt >> (14 - i)) & 1) === 1;
    const [r1, c1] = fCoords1[i]!;
    const [r2, c2] = fCoords2[i]!;
    grid[r1]![c1] = dark;
    grid[r2]![c2] = dark;
  }

  return { size, modules: grid };
}

/** Converts a QR matrix into an SVG path string with a 4-module quiet zone. */
export function qrSvgPath(text: string): { viewBox: number; d: string } {
  const { size, modules } = encodeQr(text);
  const quiet = 4;
  const parts: string[] = [];
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (modules[r]![c]) parts.push(`M${c + quiet} ${r + quiet}h1v1h-1z`);
    }
  }
  return { viewBox: size + quiet * 2, d: parts.join('') };
}
