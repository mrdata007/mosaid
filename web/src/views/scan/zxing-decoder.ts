// The JavaScript barcode reader for phones without BarcodeDetector (decoder.ts). Its own lazy chunk: imported only
// by createDecoder() when the scanner sheet opens. One small canvas in memory; nothing is sent or stored.
// Deep imports: only the readers of our formats (EAN / UPC, Code 128, Code 39, ITF, QR), not the whole library (its
// index pulls PDF417, Aztec, Data Matrix, RSS and the writers: several times the size).
import BarcodeFormat from '@zxing/library/esm/core/BarcodeFormat';
import BinaryBitmap from '@zxing/library/esm/core/BinaryBitmap';
import HybridBinarizer from '@zxing/library/esm/core/common/HybridBinarizer';
import DecodeHintType from '@zxing/library/esm/core/DecodeHintType';
import NotFoundException from '@zxing/library/esm/core/NotFoundException';
import type LuminanceSource from '@zxing/library/esm/core/LuminanceSource';
import type Result from '@zxing/library/esm/core/Result';
import type BitArray from '@zxing/library/esm/core/common/BitArray';
import Code128Reader from '@zxing/library/esm/core/oned/Code128Reader';
import Code39Reader from '@zxing/library/esm/core/oned/Code39Reader';
import ITFReader from '@zxing/library/esm/core/oned/ITFReader';
import MultiFormatUPCEANReader from '@zxing/library/esm/core/oned/MultiFormatUPCEANReader';
import OneDReader from '@zxing/library/esm/core/oned/OneDReader';
import QRCodeReader from '@zxing/library/esm/core/qrcode/QRCodeReader';
import { HTMLCanvasElementLuminanceSource } from '@zxing/library/esm/browser/HTMLCanvasElementLuminanceSource';
import type { FrameDecoder } from './decoder';

/** The 1D readers of a shop's products, one row at a time (the library's MultiFormatOneDReader without RSS / Codabar / Code 93). */
class ShopOneDReader extends OneDReader {
  private readonly readers: OneDReader[];
  constructor(hints: Map<DecodeHintType, unknown>) {
    super();
    this.readers = [new MultiFormatUPCEANReader(hints), new Code39Reader(), new Code128Reader(), new ITFReader()];
  }
  decodeRow(rowNumber: number, row: BitArray, hints?: Map<DecodeHintType, unknown>): Result {
    for (const reader of this.readers) {
      try {
        return reader.decodeRow(rowNumber, row, hints);
      } catch {
        // not this format: the next one
      }
    }
    throw new NotFoundException();
  }
  override reset(): void {
    for (const reader of this.readers) reader.reset();
  }
}

/** The longest side of the picture read (a phone camera gives 1280-1920: smaller reads faster, barcodes stay sharp). */
const MAX_SIDE = 800;

/** One picture (its grey levels) -> the code's text, or null. Exported for the tests. */
export function pictureReader(): (picture: LuminanceSource) => string | null {
  const hints = new Map<DecodeHintType, unknown>();
  hints.set(DecodeHintType.POSSIBLE_FORMATS, [
    BarcodeFormat.EAN_13,
    BarcodeFormat.EAN_8,
    BarcodeFormat.UPC_A,
    BarcodeFormat.UPC_E,
    BarcodeFormat.CODE_128,
    BarcodeFormat.CODE_39,
    BarcodeFormat.ITF,
  ]);
  hints.set(DecodeHintType.TRY_HARDER, true);
  const oneD = new ShopOneDReader(hints);
  const qr = new QRCodeReader();
  const read = (reader: { decode: (b: BinaryBitmap, h?: Map<DecodeHintType, unknown>) => { getText(): string }; reset(): void }, bitmap: BinaryBitmap) => {
    try {
      return reader.decode(bitmap, hints).getText();
    } catch {
      // NotFound / Checksum / Format: no readable code of this kind in the picture
      return null;
    } finally {
      reader.reset();
    }
  };
  return (picture) => {
    const bitmap = new BinaryBitmap(new HybridBinarizer(picture));
    // TRY_HARDER lets OneDReader rotate the canvas source in place. After a
    // miss its buffer may have a different stride, so read QR before that.
    return read(qr, bitmap) ?? read(oneD, bitmap);
  };
}

export function zxingDecoder(): FrameDecoder {
  const read = pictureReader();
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  return {
    kind: 'zxing',
    async decode(video) {
      const w = video.videoWidth;
      const h = video.videoHeight;
      if (!ctx || w === 0 || h === 0) return null;
      const scale = Math.min(1, MAX_SIDE / Math.max(w, h));
      canvas.width = Math.round(w * scale);
      canvas.height = Math.round(h * scale);
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      return read(new HTMLCanvasElementLuminanceSource(canvas));
    },
  };
}
