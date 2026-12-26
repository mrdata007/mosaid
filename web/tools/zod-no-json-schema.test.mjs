import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { exportNames, STUBBED, stub } from './zod-no-json-schema.mjs';

const WEB = join(import.meta.dirname, '..');
const zod = dirname(createRequire(join(WEB, '..', 'contract', 'package.json')).resolve('zod/package.json'));
const source = (name) => readFileSync(join(zod, 'v4', 'core', `${name}.js`), 'utf8');
const sources = (dir) => readdirSync(dir, { recursive: true }).filter((f) => /\.tsx?$/.test(f) && !/\.test\./.test(f)).map((f) => join(dir, f));

describe("zod's JSON Schema converter is left out of the web build (tools/zod-no-json-schema.mjs)", () => {
  it('matches the installed modules and names every export the classic schemas use', () => {
    expect(STUBBED.test(join(zod, 'v4', 'core', 'to-json-schema.js'))).toBe(true);
    expect(STUBBED.test(join(zod, 'v4', 'core', 'schemas.js'))).toBe(false);
    expect(exportNames(source('to-json-schema'))).toEqual(expect.arrayContaining(['createToJSONSchemaMethod', 'createStandardJSONSchemaMethod', 'process', 'finalize']));
    expect(exportNames(source('json-schema-processors'))).toEqual(expect.arrayContaining(['stringProcessor', 'objectProcessor', 'toJSONSchema']));
  });

  it('lets a schema be built and read, and says why on a conversion', () => {
    const code = stub(source('to-json-schema')).replace(/export const /g, 'const ');
    const made = new Function(`${code}; return { create: createStandardJSONSchemaMethod, finalize };`)();
    expect(() => made.create()).not.toThrow();
    expect(() => made.finalize()).toThrow(/left out of the web app/);
  });

  it('no screen converts a schema', () => {
    const uses = [...sources(join(WEB, 'src')), ...sources(join(WEB, '..', 'contract', 'src'))].filter((f) => /toJSONSchema|JSONSchemaGenerator|jsonSchema\.(input|output)/.test(readFileSync(f, 'utf8')));
    expect(uses).toEqual([]);
  });
});
