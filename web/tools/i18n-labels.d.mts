// Types of tools/i18n-labels.mjs for the TypeScript callers (vite.config.ts, vitest.config.ts, tests).
import type { Plugin } from 'vite';

type Tree = { [key: string]: string | Tree };
export const VIRTUAL_ID: string;
export const EXTRA_KEYS: string[];
export function lazyNamespaces(srcDir: string): string[];
export function registryFiles(srcDir: string): string[];
export function keysIn(code: string, namespaces: string[]): Set<string>;
export function pick(src: Tree, path: string, dst: Tree): void;
export function buildLabels(srcDir: string): Record<string, Tree>;
export function i18nLabels(srcDir: string): Plugin;
