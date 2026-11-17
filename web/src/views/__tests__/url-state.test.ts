import { describe, expect, it } from 'vitest';
import { EMPTY_VIEW_STATE, parseViewState, serializeViewState, type ViewState } from '../url-state';

describe('view state <-> query string', () => {
  it('round trip', () => {
    const s: ViewState = {
      view: 'list',
      filters: ['my_quotes', 'date:2026-11'],
      groupBy: ['customer', 'state'],
      search: [
        { field: 'customer', text: 'Atlas, Fès' },
        { field: 'number', text: 'S00' },
      ],
      sort: { field: 'date', dir: 'desc' },
      page: 4,
    };
    expect(parseViewState(serializeViewState(s))).toEqual(s);
  });

  it('defaults stay out of the URL', () => {
    expect(serializeViewState(EMPTY_VIEW_STATE)).toBe('');
    expect(parseViewState('')).toEqual(EMPTY_VIEW_STATE);
  });

  it('no f = defaults apply (null); empty f = the person removed every filter ([])', () => {
    expect(parseViewState('page=2').filters).toBeNull();
    expect(parseViewState('f=').filters).toEqual([]);
    expect(serializeViewState({ ...EMPTY_VIEW_STATE, filters: [] })).toBe('f=');
  });

  it('bad values fall back safely', () => {
    expect(parseViewState('page=-3').page).toBe(1);
    expect(parseViewState('page=abc').page).toBe(1);
    expect(parseViewState('q=nocolon&q=field:').search).toEqual([]);
    expect(parseViewState('f=,a,,b,').filters).toEqual(['a', 'b']);
  });
});
