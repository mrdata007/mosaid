// pdfkit 0.20 ships no type declarations for its main entry: the few calls used here, as documented
// at pdfkit.org (Getting started, Text, Vector graphics). [Docs: pdfkit.org/docs, pdfkit 0.20.2]
declare module 'pdfkit' {
  interface TextOptions {
    width?: number;
    align?: 'left' | 'center' | 'right' | 'justify';
    continued?: boolean;
    lineBreak?: boolean;
    horizontalScaling?: number;
    /** Number: the baseline sits this many points ABOVE y (negative = below); default 'top' (pdfkit.org/docs/text). */
    baseline?: number | 'top' | 'alphabetic' | 'middle' | 'bottom';
  }
  /** A picture opened once and drawn on many pages (pdfkit.org/docs/images). */
  interface OpenedImage { width: number; height: number; label: string }
  interface DocumentOptions {
    autoFirstPage?: boolean;
    size?: string | [number, number];
    margin?: number;
    margins?: { top: number; bottom: number; left: number; right: number };
    compress?: boolean;
    info?: Record<string, string | Date>;
    font?: string;
    /** Keep pages in memory so they can be revisited (switchToPage) before end(). */
    bufferPages?: boolean;
  }
  class PDFDocument {
    constructor(options?: DocumentOptions);
    page: { width: number; height: number; margins: { top: number; bottom: number; left: number; right: number } };
    y: number;
    on(event: 'data', fn: (chunk: Buffer) => void): this;
    on(event: 'end', fn: () => void): this;
    on(event: 'error', fn: (e: Error) => void): this;
    /** After each addPage, the first page excepted (pdfkit.org/docs/getting_started, "Adding pages"). */
    on(event: 'pageAdded', fn: () => void): this;
    font(name: string): this;
    /** A font file under a name, then doc.font(name) (pdfkit.org/docs/text, "Fonts"). */
    registerFont(name: string, src: Buffer | string): this;
    /** Line height of the current font and size, with its line gap when includeGap (pdfkit.org/docs/text). */
    currentLineHeight(includeGap?: boolean): number;
    fontSize(size: number): this;
    fillColor(color: string, opacity?: number): this;
    text(text: string, x?: number, y?: number, options?: TextOptions): this;
    text(text: string, options?: TextOptions): this;
    /** Width in points of the text in the current font and size (pdfkit.org/docs/text, "widthOfString"). */
    widthOfString(text: string): number;
    moveDown(lines?: number): this;
    /** Height in points of the text wrapped at options.width (pdfkit.org/docs/text, "heightOfString"). */
    heightOfString(text: string, options?: TextOptions): number;
    addPage(options?: DocumentOptions): this;
    /** With bufferPages: the pages kept, then go back to one of them (pdfkit.org/docs, "Switching to previous pages"). */
    bufferedPageRange(): { start: number; count: number };
    switchToPage(n: number): this;
    save(): this;
    restore(): this;
    transform(a: number, b: number, c: number, d: number, e: number, f: number): this;
    rect(x: number, y: number, width: number, height: number): this;
    roundedRect(x: number, y: number, width: number, height: number, radius?: number): this;
    fill(color?: string): this;
    openImage(src: string | Buffer): OpenedImage;
    image(src: string | Buffer | OpenedImage, x: number, y: number, options?: { fit?: [number, number]; align?: string; valign?: string; width?: number; height?: number }): this;
    clip(rule?: 'even-odd' | 'non-zero'): this;
    lineWidth(width: number): this;
    rotate(angle: number, options?: { origin?: [number, number] }): this;
    moveTo(x: number, y: number): this;
    lineTo(x: number, y: number): this;
    stroke(color?: string): this;
    end(): void;
  }
  export default PDFDocument;
}
