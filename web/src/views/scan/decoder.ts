// Camera barcode scan (Ali 2026-12-03): what reads a code from the live camera picture. Frames never leave the
// phone: each one is drawn to an in-memory canvas (or handed to the browser's own detector), read, and dropped.
// 1. The browser's BarcodeDetector (Android Chrome) when it reads the formats below: no download at all.
// 2. Otherwise (iPhone Safari, Firefox) @zxing/library, a pure-JavaScript reader (Apache-2.0, no wasm, no worker,
//    no eval: the CSP stays script-src 'self'), loaded ONLY when the scanner sheet opens (its own lazy chunk).

/** The formats a shop meets on its products: EAN-13 / EAN-8, UPC-A / UPC-E, Code 128, Code 39, ITF, QR. */
export const SCAN_FORMATS = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'itf', 'qr_code'] as const;
export type ScanFormat = (typeof SCAN_FORMATS)[number];

/** Reads one frame: the code's text, or null when none is in the picture. */
export interface FrameDecoder {
  readonly kind: 'native' | 'zxing';
  decode(video: HTMLVideoElement): Promise<string | null>;
}

interface NativeDetector {
  detect(source: HTMLVideoElement): Promise<{ rawValue: string }[]>;
}
interface NativeDetectorCtor {
  new (o: { formats: string[] }): NativeDetector;
  getSupportedFormats?: () => Promise<string[]>;
}

function nativeCtor(): NativeDetectorCtor | null {
  const C = (globalThis as unknown as { BarcodeDetector?: NativeDetectorCtor }).BarcodeDetector;
  return typeof C === 'function' ? C : null;
}

/** The browser's own reader, when it knows at least the EAN-13 and Code 128 formats; else null. */
export async function nativeDecoder(): Promise<FrameDecoder | null> {
  const C = nativeCtor();
  if (!C) return null;
  try {
    const supported = C.getSupportedFormats ? await C.getSupportedFormats() : [...SCAN_FORMATS];
    const formats = SCAN_FORMATS.filter((f) => supported.includes(f));
    if (!formats.includes('ean_13') || !formats.includes('code_128')) return null;
    const detector = new C({ formats });
    return {
      kind: 'native',
      async decode(video) {
        const found = await detector.detect(video);
        const code = found.find((b) => typeof b.rawValue === 'string' && b.rawValue.trim() !== '');
        return code ? code.rawValue : null;
      },
    };
  } catch {
    return null;
  }
}

/** The reader to use on this phone: the native one, else the JavaScript one (downloaded now, once). */
export async function createDecoder(): Promise<FrameDecoder> {
  const native = await nativeDecoder();
  if (native) return native;
  const { zxingDecoder } = await import('./zxing-decoder');
  return zxingDecoder();
}
