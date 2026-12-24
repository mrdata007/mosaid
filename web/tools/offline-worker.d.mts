import type { Plugin } from 'vite';
export function filesToKeep(bundle: Record<string, unknown>, srcDir: string): string[];
export function workerSource(files: string[], entry: string, version: string): string;
export function offlineWorker(srcDir: string): Plugin;
