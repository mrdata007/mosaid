// Made-up A4 pictures for the letterhead tests (1605): a coloured band at the foot, nothing else.
import { crc32, deflateSync } from 'node:zlib';

const chunk = (type: string, body: Buffer) => {
  const named = Buffer.concat([Buffer.from(type, 'latin1'), body]);
  const n = Buffer.alloc(4);
  n.writeUInt32BE(body.length);
  const c = Buffer.alloc(4);
  c.writeUInt32BE(crc32(named));
  return Buffer.concat([n, named, c]);
};

export function a4Png(o: { width?: number; height?: number; alpha?: boolean; palette?: boolean; text?: string; idat?: Buffer; bits?: number; interlaced?: boolean } = {}): Buffer {
  const width = o.width ?? 794;
  const height = o.height ?? 1123;
  const step = o.palette ? 1 : o.alpha ? 4 : 3;
  const raw = Buffer.alloc((width * step + 1) * height);
  for (let y = 0; y < height; y++) {
    const band = y > height * 0.9;
    for (let x = 0; x < width; x++) {
      const p = y * (width * step + 1) + 1 + x * step;
      if (o.palette) raw[p] = band ? 1 : 0;
      else {
        const rgb = band ? [233, 221, 205] : o.alpha ? [0, 0, 0] : [255, 255, 255];
        raw.set(rgb, p);
        if (o.alpha) raw[p + 3] = band ? 255 : 0;
      }
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = o.bits ?? 8;
  ihdr[12] = o.interlaced ? 1 : 0;
  ihdr[9] = o.palette ? 3 : o.alpha ? 6 : 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    ...(o.palette ? [chunk('PLTE', Buffer.from([0, 0, 0, 233, 221, 205])), chunk('tRNS', Buffer.from([0]))] : []),
    ...(o.text ? [chunk('tEXt', Buffer.from(o.text))] : []),
    chunk('IDAT', o.idat ?? deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** The segments of a JPEG with a short made-up scan: enough for every reader of its header (never drawn in a test). */
export function a4Jpeg(o: { width?: number; height?: number; channels?: number; exif?: string; pad?: number } = {}): Buffer {
  const seg = (marker: number, body: Buffer) => {
    const h = Buffer.from([0xff, marker, 0, 0]);
    h.writeUInt16BE(body.length + 2, 2);
    return Buffer.concat([h, body]);
  };
  const n = o.channels ?? 3;
  const sof = Buffer.alloc(6 + 3 * n);
  sof[0] = 8;
  sof.writeUInt16BE(o.height ?? 1123, 1);
  sof.writeUInt16BE(o.width ?? 794, 3);
  sof[5] = n;
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    ...(o.exif ? [seg(0xe1, Buffer.from(`Exif\0\0${o.exif}`)), seg(0xfe, Buffer.from(o.exif))] : []),
    seg(0xc0, sof),
    seg(0xda, Buffer.alloc(10)),
    Buffer.alloc(100 + (o.pad ?? 0), 0x55),
    Buffer.from([0xff, 0xd9]),
  ]);
}
