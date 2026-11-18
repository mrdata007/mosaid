// Types of tools/diff.mjs for the TypeScript callers (e2e/replica/diff.spec.ts).
export interface Rgba {
  width: number;
  height: number;
  data: Uint8Array | Buffer;
}
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface EdgeResult {
  ratio: number;
  edgePixels: number;
  missed: number;
  edgesA: Uint8Array;
  edgesB: Uint8Array;
}
export const DEFAULT_TOLERANCE: number;
export const WARN_RATIO: number;
export function edgeMap(img: Rgba, threshold?: number): Uint8Array;
export function compareEdges(a: Rgba, b: Rgba, opts?: { tolerance?: number; masks?: Rect[]; regions?: Rect[] }): EdgeResult;
export function subtractRect(r: Rect, hole: Rect): Rect[];
export function masksMinusChrome(masks: Rect[], chrome: Rect[]): Rect[];
export function insetRects(rects: Rect[], inset: number): Rect[];
export function resize(img: Rgba, width: number, height?: number): Rgba & { data: Buffer };
export function crop(img: Rgba, width: number, height: number): Rgba & { data: Buffer };
export function writeReport(dir: string, ours: Rgba, ref: Rgba, result: EdgeResult): void;
export function findReference(id: string): string | null;
export function findSpec(id: string): string | null;
export function readImage(path: string): Rgba;
export function main(argv: string[]): Promise<number>;
