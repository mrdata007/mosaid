// Vite plugin: zod's JSON Schema converter is left out of the web app (bundle budget). zod's classic schemas
// import it to offer .toJSONSchema(), so the bundler cannot drop it, and no screen converts a schema: about
// 4 kB gzip of the first load for nothing. The two modules are replaced by stubs with the same export names;
// a call throws and says why. A zod upgrade that renames an export fails the build, not a screen.
import { readFileSync } from 'node:fs';

export const STUBBED = /[\\/]zod[\\/]v4[\\/]core[\\/](to-json-schema|json-schema-processors)\.js$/;

/** Every name a module of zod exports: `export const|function x` and `export { a as b }`. */
export function exportNames(code) {
  const out = new Set();
  for (const m of code.matchAll(/^export (?:const|function) (\w+)/gm)) out.add(m[1]);
  for (const m of code.matchAll(/^export \{([^}]*)\}/gm)) for (const n of m[1].split(',')) if (n.trim()) out.add(n.trim().split(/\s+as\s+/).pop());
  return [...out];
}

/** The stub module: the create*Method factories run while a schema is read, so they return the thrower. */
export function stub(code) {
  const off = "const off = () => { throw new Error('JSON Schema conversion is left out of the web app (tools/zod-no-json-schema.mjs)'); };";
  return [off, ...exportNames(code).map((n) => `export const ${n} = ${/^create\w+Method$/.test(n) ? '() => off' : 'off'};`)].join('\n');
}

export function zodNoJsonSchema() {
  return {
    name: 'zod-no-json-schema',
    apply: 'build',
    load(id) {
      return STUBBED.test(id) ? stub(readFileSync(id, 'utf8')) : null;
    },
  };
}
