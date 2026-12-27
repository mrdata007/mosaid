import type { Plugin } from 'vite';
export declare const STUBBED: RegExp;
export declare function exportNames(code: string): string[];
export declare function stub(code: string): string;
export declare function zodNoJsonSchema(): Plugin;
