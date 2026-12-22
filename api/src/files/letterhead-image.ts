// 1605: checks and cleans an uploaded letterhead picture (the A4 page drawn behind a company's documents).
// The type comes from the bytes: PNG or JPEG only (no SVG, no address to fetch). Portrait A4, bounded pixels and weight.
//   PNG   rebuilt from its own pixels: the text / metadata chunks are dropped, a transparent picture is laid on white
//         once here (pdfkit would redo it for every PDF), and the inflated size must be exactly the announced one (a
//         small file cannot unpack into gigabytes). 8 bits or less per sample, not interlaced: every usual export.
//   JPEG  grey or colour (not CMYK); photo metadata (EXIF, place, comments) dropped; pixels untouched.
// Same bytes in, same bytes out. A full-size transparent picture takes seconds of work: it is done a few rows at a time so
// the other requests go on, and one picture at a time so two uploads never hold their pixels in memory together.
import { setImmediate as nextTurn } from 'node:timers/promises';
import { promisify } from 'node:util';
import { crc32, deflate, inflate } from 'node:zlib';
import { LETTERHEAD_MAX_BYTES, LETTERHEAD_MAX_HEIGHT, LETTERHEAD_MAX_WIDTH, LETTERHEAD_MIN_WIDTH } from '@erp/contract';
import { ApiError } from '../errors.js';
import { sniffMime } from './sniff.js';

export interface LetterheadImage {
  mime: 'image/png' | 'image/jpeg';
  data: Buffer;
}

const A4 = 297 / 210;
const refuse = (why: string): never => {
  throw new ApiError(400, 'invalid_file', why);
};

function checkPixels(width: number, height: number): void {
  if (width < LETTERHEAD_MIN_WIDTH || width > LETTERHEAD_MAX_WIDTH || height > LETTERHEAD_MAX_HEIGHT) refuse('letterhead_pixels');
  if (Math.abs(height / width / A4 - 1) > 0.015) refuse('letterhead_not_a4');
}

let turn: Promise<unknown> = Promise.resolve();
export function letterheadImage(input: Buffer): Promise<LetterheadImage> {
  const mine = turn.then(() => clean(input));
  turn = mine.catch(() => undefined);
  return mine;
}

/** Rows of pixels worked on before the other requests get their turn (a few milliseconds). */
const ROWS_A_TURN = 32;

async function clean(input: Buffer): Promise<LetterheadImage> {
  const mime = sniffMime(input);
  let out: LetterheadImage;
  if (mime === 'image/png') out = { mime, data: await cleanPng(input) };
  else if (mime === 'image/jpeg') out = { mime, data: cleanJpeg(input) };
  else return refuse('letterhead_type');
  if (out.data.length > LETTERHEAD_MAX_BYTES) throw new ApiError(413, 'too_large');
  return out;
}

// ---- PNG -------------------------------------------------------------------------------------------------------------
const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

function chunk(type: string, body: Buffer): Buffer {
  const named = Buffer.concat([Buffer.from(type, 'latin1'), body]);
  const head = Buffer.alloc(4);
  head.writeUInt32BE(body.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(named));
  return Buffer.concat([head, named, crc]);
}

function png(width: number, height: number, bits: number, colour: number, palette: Buffer | null, idat: Buffer): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = bits;
  ihdr[9] = colour;
  return Buffer.concat([SIGNATURE, chunk('IHDR', ihdr), ...(palette ? [chunk('PLTE', palette)] : []), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
}

async function cleanPng(b: Buffer): Promise<Buffer> {
  let ihdr: Buffer | null = null;
  let palette: Buffer | null = null;
  let alpha: Buffer | null = null;
  let ended = false;
  const parts: Buffer[] = [];
  for (let at = 8; at + 12 <= b.length && !ended; ) {
    const size = b.readUInt32BE(at);
    if (at + 12 + size > b.length) refuse('letterhead_broken');
    const type = b.toString('latin1', at + 4, at + 8);
    const body = b.subarray(at + 8, at + 8 + size);
    if (type === 'IHDR') ihdr = body;
    else if (type === 'PLTE') palette = Buffer.from(body);
    else if (type === 'tRNS') alpha = Buffer.from(body);
    else if (type === 'IDAT') parts.push(body);
    else if (type === 'IEND') ended = true;
    at += 12 + size;
  }
  if (!ihdr || ihdr.length !== 13 || !ended || parts.length === 0) return refuse('letterhead_broken');
  const width = ihdr.readUInt32BE(0);
  const height = ihdr.readUInt32BE(4);
  checkPixels(width, height);
  const bits = ihdr[8]!;
  const colour = ihdr[9]!;
  const channels = CHANNELS[colour];
  if (!channels || ihdr[10] !== 0 || ihdr[11] !== 0 || ihdr[12] !== 0) return refuse('letterhead_png_kind');
  if (![1, 2, 4, 8].includes(bits) || (bits !== 8 && channels !== 1)) return refuse('letterhead_png_kind');
  if (colour === 3 && (!palette || palette.length === 0 || palette.length % 3 !== 0 || palette.length > 768)) return refuse('letterhead_broken');
  if (colour !== 3) palette = null;

  const stride = Math.ceil((width * channels * bits) / 8);
  const expected = (stride + 1) * height;
  const idat = Buffer.concat(parts);
  const raw = await promisify(inflate)(idat, { maxOutputLength: expected }).catch(() => refuse('letterhead_broken'));
  if (raw.length !== expected) return refuse('letterhead_broken');
  for (let y = 0; y < height; y++) if (raw[y * (stride + 1)]! > 4) refuse('letterhead_broken');

  if (!alpha && colour !== 4 && colour !== 6) return png(width, height, bits, colour, palette, idat);

  // Transparent: on white, as plain colour.
  const pixels = await unfilter(raw, height, stride, Math.max(1, (channels * bits) / 8));
  const rgbStride = width * 3;
  const out = Buffer.alloc((rgbStride + 1) * height);
  let above = Buffer.alloc(rgbStride);
  const max = (1 << bits) - 1;
  for (let y = 0; y < height; y++) {
    if (y % ROWS_A_TURN === 0) await nextTurn();
    const row = Buffer.alloc(rgbStride);
    for (let x = 0; x < width; x++) {
      let r: number, g: number, bl: number, a: number;
      if (channels === 1) {
        const bit = x * bits;
        const v = (pixels[y * stride + (bit >> 3)]! >> (8 - bits - (bit & 7))) & max;
        if (colour === 3) {
          r = palette![v * 3] ?? 0;
          g = palette![v * 3 + 1] ?? 0;
          bl = palette![v * 3 + 2] ?? 0;
          a = alpha![v] ?? 255;
        } else {
          r = g = bl = Math.round((v * 255) / max);
          a = alpha!.length >= 2 && alpha!.readUInt16BE(0) === v ? 0 : 255;
        }
      } else {
        const p = y * stride + x * channels;
        r = pixels[p]!;
        g = channels === 2 ? r : pixels[p + 1]!;
        bl = channels === 2 ? r : pixels[p + 2]!;
        a = channels === 3
          ? alpha!.length >= 6 && alpha!.readUInt16BE(0) === r && alpha!.readUInt16BE(2) === g && alpha!.readUInt16BE(4) === bl ? 0 : 255
          : pixels[p + channels - 1]!;
      }
      const w = 255 * (255 - a);
      row[x * 3] = Math.round((r * a + w) / 255);
      row[x * 3 + 1] = Math.round((g * a + w) / 255);
      row[x * 3 + 2] = Math.round((bl * a + w) / 255);
    }
    // Filter 2 (difference with the row above): flat artwork packs to almost nothing.
    const at = y * (rgbStride + 1);
    out[at] = 2;
    for (let i = 0; i < rgbStride; i++) out[at + 1 + i] = (row[i]! - above[i]!) & 0xff;
    above = row;
  }
  return png(width, height, 8, 2, null, await promisify(deflate)(out));
}

/** PNG row filters undone (PNG specification, "Filter types"): the samples, one row after the other. */
async function unfilter(raw: Buffer, height: number, stride: number, step: number): Promise<Buffer> {
  const out = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    if (y % ROWS_A_TURN === 0) await nextTurn();
    const filter = raw[y * (stride + 1)]!;
    const src = y * (stride + 1) + 1;
    const dst = y * stride;
    for (let i = 0; i < stride; i++) {
      const left = i >= step ? out[dst + i - step]! : 0;
      const up = y > 0 ? out[dst + i - stride]! : 0;
      const corner = y > 0 && i >= step ? out[dst + i - stride - step]! : 0;
      let add = 0;
      if (filter === 1) add = left;
      else if (filter === 2) add = up;
      else if (filter === 3) add = (left + up) >> 1;
      else if (filter === 4) {
        const p = left + up - corner;
        const dl = Math.abs(p - left);
        const du = Math.abs(p - up);
        const dc = Math.abs(p - corner);
        add = dl <= du && dl <= dc ? left : du <= dc ? up : corner;
      }
      out[dst + i] = (raw[src + i]! + add) & 0xff;
    }
  }
  return out;
}

// ---- JPEG ------------------------------------------------------------------------------------------------------------
function cleanJpeg(b: Buffer): Buffer {
  const kept: Buffer[] = [b.subarray(0, 2)];
  let sized = false;
  for (let at = 2; at + 4 <= b.length; ) {
    if (b[at] !== 0xff) refuse('letterhead_broken');
    const marker = b[at + 1]!;
    if (marker === 0xff) {
      at += 1; // fill byte
      continue;
    }
    const size = b.readUInt16BE(at + 2);
    if (size < 2 || at + 2 + size > b.length) refuse('letterhead_broken');
    const segment = b.subarray(at, at + 2 + size);
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      // baseline, extended or progressive; 8 bits; grey or colour
      if (sized || marker > 0xc2 || size < 8 || segment[4] !== 8 || ![1, 3].includes(segment[9]!)) refuse('letterhead_jpeg_kind');
      checkPixels(segment.readUInt16BE(7), segment.readUInt16BE(5));
      sized = true;
    }
    if (marker === 0xda) {
      const end = b.lastIndexOf(Buffer.from([0xff, 0xd9]));
      if (!sized || end < at + 2 + size) refuse('letterhead_broken');
      kept.push(b.subarray(at, end + 2));
      return Buffer.concat(kept);
    }
    // APP1-APP13, APP15 and comments: metadata. APP0 (JFIF) and APP14 (colour coding) stay.
    if (!((marker >= 0xe1 && marker <= 0xed) || marker === 0xef || marker === 0xfe)) kept.push(segment);
    at += 2 + size;
  }
  return refuse('letterhead_broken');
}
