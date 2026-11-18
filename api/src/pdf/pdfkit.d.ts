// pdfkit 0.20 ships no type declarations for its main entry: the few calls used here, as documented
// at pdfkit.org (Getting started, Text, Vector graphics). [Docs: pdfkit.org/docs, pdfkit 0.20.2]
declare module 'pdfkit' {
  interface TextOptions {
    width?: number;
    align?: 'left' | 'center' | 'right' | 'justify';
    continued?: boolean;
    lineBreak?: boolean;
  }
  interface DocumentOptions {
    size?: string | [number, number];
    margin?: number;
    compress?: boolean;
    info?: Record<string, string | Date>;
    font?: string;
  }
  class PDFDocument {
    constructor(options?: DocumentOptions);
    page: { width: number; height: number };
    y: number;
    on(event: 'data', fn: (chunk: Buffer) => void): this;
    on(event: 'end', fn: () => void): this;
    on(event: 'error', fn: (e: Error) => void): this;
    font(name: string): this;
    fontSize(size: number): this;
    fillColor(color: string, opacity?: number): this;
    text(text: string, x?: number, y?: number, options?: TextOptions): this;
    text(text: string, options?: TextOptions): this;
    /** Width in points of the text in the current font and size (pdfkit.org/docs/text, "widthOfString"). */
    widthOfString(text: string): number;
    moveDown(lines?: number): this;
    save(): this;
    restore(): this;
    rotate(angle: number, options?: { origin?: [number, number] }): this;
    moveTo(x: number, y: number): this;
    lineTo(x: number, y: number): this;
    stroke(color?: string): this;
    end(): void;
  }
  export default PDFDocument;
}
