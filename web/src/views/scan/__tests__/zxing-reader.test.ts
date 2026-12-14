// The JavaScript reader (iPhone / Firefox path) really reads a barcode: an EAN-13 drawn here bar by bar (no image
// file), a blank picture reads nothing. Only the formats the shop needs are bundled (zxing-decoder.ts deep imports).
import RGBLuminanceSource from '@zxing/library/esm/core/RGBLuminanceSource';
import { describe, expect, it } from 'vitest';
import { pictureReader } from '../zxing-decoder';
import { encodeQr } from '../../../apps/inbox/qr';

const L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
const R = L.map((c) => [...c].map((b) => (b === '1' ? '0' : '1')).join(''));
const G = R.map((c) => [...c].reverse().join(''));
const PARITY = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];

/** The modules (1 = black) of an EAN-13 code with its quiet zones. */
function ean13Modules(code: string): string {
  const d = [...code].map(Number);
  const parity = PARITY[d[0]!]!;
  const left = d.slice(1, 7).map((x, i) => (parity[i] === 'L' ? L[x]! : G[x]!)).join('');
  const right = d.slice(7).map((x) => R[x]!).join('');
  const quiet = '0'.repeat(11);
  return `${quiet}101${left}01010${right}101${quiet}`;
}

/** A grey picture of the modules: 3 pixels per module, 40 rows. */
function picture(modules: string, scale = 3, rows = 40): RGBLuminanceSource {
  const width = modules.length * scale;
  const pixels = new Uint8ClampedArray(width * rows);
  for (let y = 0; y < rows; y++) for (let x = 0; x < width; x++) pixels[y * width + x] = modules[Math.floor(x / scale)] === '1' ? 0 : 255;
  return new RGBLuminanceSource(pixels, width, rows);
}

describe('the JavaScript barcode reader', () => {
  it('reads a QR code on a rectangular camera frame with in-place rotation', () => {
    const { size, modules } = encodeQr('TEST-F24-QR');
    const w = 640, h = 480, scale = 12;
    const pixels = new Uint8ClampedArray(w * h).fill(255);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const row = Math.floor((y - h / 2) / scale + size / 2);
        const col = Math.floor((x - w / 2) / scale + size / 2);
        if (modules[row]?.[col]) pixels[y * w + x] = 0;
      }
    }
    // Like HTMLCanvasElementLuminanceSource, the rotated buffer replaces
    // the original pixels, and the object still reports the initial width.
    const frame = new RGBLuminanceSource(pixels, w, h);
    frame.isRotateSupported = () => true;
    frame.rotateCounterClockwise = () => {
      const before = pixels.slice();
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) pixels[(w - 1 - x) * h + y] = before[y * w + x]!;
      }
      return frame;
    };
    expect(pictureReader()(frame)).toBe('TEST-F24-QR');
  });

  it('reads an EAN-13', () => {
    const read = pictureReader();
    expect(read(picture(ean13Modules('4006381333931')))).toBe('4006381333931');
    const moroccan = `611124570123${checkDigit('611124570123')}`;
    expect(read(picture(ean13Modules(moroccan)))).toBe(moroccan);
  });

  it('a picture without a code reads nothing', () => {
    expect(pictureReader()(picture('0'.repeat(120)))).toBeNull();
  });
});

function checkDigit(twelve: string): string {
  const sum = [...twelve].map(Number).reduce((a, x, i) => a + x * (i % 2 === 0 ? 1 : 3), 0);
  return String((10 - (sum % 10)) % 10);
}
