import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it, vi } from 'vitest';
import { buildPrompt, readPhoto } from '../../src/photo/reader.js';
import type { CatalogItem } from '../../src/photo/types.js';

const catalog: CatalogItem[] = [
  { code: 'EX-PLANK', name_fr: 'Planche hêtre', unit: 'piece' },
  { code: 'EX-SCREW', name_fr: 'Vis 4x40', unit: 'box' },
];

function tmpImage(name: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'gate-tests-reader-'));
  const file = join(dir, name);
  writeFileSync(file, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  return file;
}

/** A fake client exposing only messages.parse. Never touches the network. */
function fakeClient(parse: (...args: unknown[]) => Promise<unknown>): {
  client: Anthropic;
  parse: ReturnType<typeof vi.fn>;
} {
  const fn = vi.fn(parse);
  return { client: { messages: { parse: fn } } as unknown as Anthropic, parse: fn };
}

function message(overrides: Record<string, unknown>): Record<string, unknown> {
  return {
    stop_reason: 'end_turn',
    parsed_output: { lines: [] },
    usage: { input_tokens: 0, output_tokens: 0 },
    content: [],
    ...overrides,
  };
}

describe('readPhoto', () => {
  it('returns the parsed lines and token usage on success', async () => {
    const { client, parse } = fakeClient(async () =>
      message({
        parsed_output: { lines: [{ item_code: 'A', quantity: 3, unit: 'piece' }] },
        usage: { input_tokens: 1000, output_tokens: 50 },
      }),
    );
    const result = await readPhoto(client, 'claude-opus-5-5', tmpImage('p1.jpg'), catalog);
    expect(result).toEqual({
      ok: true,
      lines: [{ item_code: 'A', quantity: 3, unit: 'piece' }],
      inputTokens: 1000,
      outputTokens: 50,
    });

    expect(parse).toHaveBeenCalledTimes(1);
    const params = parse.mock.calls[0]?.[0] as {
      model: string;
      max_tokens: number;
      output_config: { format: { type: string }; effort: string };
      messages: Array<{ role: string; content: Array<Record<string, unknown>> }>;
    };
    expect(params.model).toBe('claude-opus-5-5');
    expect(params.max_tokens).toBe(16000);
    expect(params.output_config.effort).toBe('high');
    expect(params.output_config.format.type).toBe('json_schema');
    expect(params).not.toHaveProperty('fallbacks');
    const content = params.messages[0]?.content ?? [];
    expect(content[0]).toMatchObject({
      type: 'image',
      source: { type: 'base64', media_type: 'image/jpeg', data: '/9j/2Q==' },
    });
    expect(content[1]).toEqual({ type: 'text', text: buildPrompt(catalog) });
  });

  it('accepts an empty list (blurry photo / no materials)', async () => {
    const { client } = fakeClient(async () => message({ parsed_output: { lines: [] } }));
    const result = await readPhoto(client, 'm', tmpImage('blurry.png'), catalog);
    expect(result).toMatchObject({ ok: true, lines: [] });
  });

  it('uses the right media type for png and webp', async () => {
    const { client, parse } = fakeClient(async () => message({}));
    await readPhoto(client, 'm', tmpImage('a.PNG'), catalog);
    await readPhoto(client, 'm', tmpImage('b.webp'), catalog);
    await readPhoto(client, 'm', tmpImage('c.jpeg'), catalog);
    const types = parse.mock.calls.map(
      (c) =>
        (c[0] as { messages: Array<{ content: Array<{ source?: { media_type: string } }> }> })
          .messages[0]?.content[0]?.source?.media_type,
    );
    expect(types).toEqual(['image/png', 'image/webp', 'image/jpeg']);
  });

  it('reports a refusal, even if some output was parsed', async () => {
    const { client } = fakeClient(async () =>
      message({ stop_reason: 'refusal', parsed_output: { lines: [] } }),
    );
    const result = await readPhoto(client, 'm', tmpImage('p.jpg'), catalog);
    expect(result).toMatchObject({ ok: false, reason: 'refusal' });
  });

  it('reports parse_failed when parsed_output is null', async () => {
    const { client } = fakeClient(async () => message({ parsed_output: null }));
    const result = await readPhoto(client, 'm', tmpImage('p.jpg'), catalog);
    expect(result).toMatchObject({ ok: false, reason: 'parse_failed' });
  });

  it('reports parse_failed when the SDK cannot parse the structured output', async () => {
    const { client } = fakeClient(async () => {
      throw new Anthropic.AnthropicError('Failed to parse structured output: bad JSON');
    });
    const result = await readPhoto(client, 'm', tmpImage('p.jpg'), catalog);
    expect(result).toMatchObject({ ok: false, reason: 'parse_failed' });
    if (!result.ok) expect(result.detail).toContain('bad JSON');
  });

  it('reports api_error when the API throws', async () => {
    const { client } = fakeClient(async () => {
      throw new Anthropic.APIError(
        429,
        { type: 'error', error: { type: 'rate_limit_error', message: 'rate limited' } },
        undefined,
        new Headers(),
      );
    });
    const result = await readPhoto(client, 'm', tmpImage('p.jpg'), catalog);
    expect(result).toMatchObject({ ok: false, reason: 'api_error' });
    if (!result.ok) {
      expect(result.detail).toContain('429');
      expect(result.detail).toContain('rate limited');
    }
  });

  it('rejects unsupported file types without calling the API', async () => {
    const { client, parse } = fakeClient(async () => message({}));
    const result = await readPhoto(client, 'm', tmpImage('anim.gif'), catalog);
    expect(result).toMatchObject({ ok: false, reason: 'api_error' });
    if (!result.ok) expect(result.detail).toContain('unsupported file type');
    expect(parse).not.toHaveBeenCalled();
  });

  it('reports api_error (no crash) when the photo file is missing', async () => {
    const { client, parse } = fakeClient(async () => message({}));
    const result = await readPhoto(client, 'm', join(tmpdir(), 'does-not-exist-123.jpg'), catalog);
    expect(result).toMatchObject({ ok: false, reason: 'api_error' });
    expect(parse).not.toHaveBeenCalled();
  });
});

describe('buildPrompt', () => {
  it('lists every catalog code and unit and the leave-it-out rule', () => {
    const prompt = buildPrompt(catalog);
    for (const item of catalog) {
      expect(prompt).toContain(item.code);
      expect(prompt).toContain(item.unit);
    }
    expect(prompt).toContain('If you cannot see an item clearly, leave it out.');
  });
});
