import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyMoLayer, moLayerOn } from './layer';

describe('Mosaid layer switch (W-D4b §1)', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('is off by default: <html> has no data-mo-layer', () => {
    expect(moLayerOn()).toBe(false);
    applyMoLayer(document);
    expect(document.documentElement.hasAttribute('data-mo-layer')).toBe(false);
  });

  it('VITE_MO_LAYER=1 turns it on', () => {
    vi.stubEnv('VITE_MO_LAYER', '1');
    applyMoLayer(document);
    expect(document.documentElement.hasAttribute('data-mo-layer')).toBe(true);
    applyMoLayer(document, false);
    expect(document.documentElement.hasAttribute('data-mo-layer')).toBe(false);
  });
});
