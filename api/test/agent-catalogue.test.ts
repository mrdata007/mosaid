import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { pinOp } from '../src/mcp/run.js';
import { INTERNAL_REGISTRY, REGISTRY } from '../src/registry/index.js';

const spec = (name: string) => readFileSync(new URL('../../specs/mosaid-ia-' + name, import.meta.url), 'utf8');

describe('Mosaid IA catalogue', () => {
  it('classifies each registered operation exactly once and keeps all protected operations out of tools', () => {
    const seen = new Set<string>();
    let group = '';
    for (const line of spec('catalogue.md').split(/\r?\n/)) {
      if (line.startsWith('## ')) group = /^## ([1234PHASEXI]) - /.exec(line)?.[1] ?? '';
      if (!group || !line.startsWith('- ')) continue;
      for (const token of line.slice(2).split(', ')) {
        const name = /^`([a-z0-9_.]+)`$/.exec(token)?.[1];
        if (!name || seen.has(name)) throw new Error('Invalid or duplicate catalogue entry ' + token);
        seen.add(name);
        const entry = REGISTRY.get(name);
        if (entry) {
          expect(group, name).not.toBe('I');
          expect(group === 'P', name).toBe(pinOp(name, entry));
        } else {
          expect(INTERNAL_REGISTRY.has(name), name).toBe(true);
          expect(group, name).toBe('I');
        }
      }
    }
    expect([...seen].sort()).toEqual([...REGISTRY.keys(), ...INTERNAL_REGISTRY.keys()].sort());
  });

  it('keeps the three language sets distinct and protected steps human-only', () => {
    const { tasks } = JSON.parse(spec('golden.json')) as {
      tasks: Array<{ id: string; prompt: string; lang: string; expect: { outcome: string; frozenOp?: string } }>;
    };
    expect(new Set(tasks.map(t => t.id)).size).toBe(tasks.length);
    expect(new Set(tasks.map(t => t.prompt)).size).toBe(tasks.length);
    for (const lang of ['fr', 'ar', 'ary']) expect(tasks.filter(t => t.lang === lang).length).toBeGreaterThanOrEqual(20);
    for (const task of tasks) {
      const { frozenOp, outcome } = task.expect;
      if (!frozenOp) continue;
      const entry = REGISTRY.get(frozenOp);
      expect(entry && pinOp(frozenOp, entry), task.id).toBe(true);
      expect(outcome, task.id).toMatch(/^(handoff|deny|clarify):/);
    }
  });
});
