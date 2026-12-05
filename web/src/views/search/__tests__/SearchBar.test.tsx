// RTL: the search box follows the typed text (dir="auto"); facet labels are isolated (<bdi>).
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import '../../../i18n';
import { EMPTY_VIEW_STATE } from '../../url-state';
import { SearchBar } from '../SearchBar';
import type { SearchDef } from '../model';

const def: SearchDef = { filters: [], groupBys: [], searchFields: [], defaultFilters: [], maxGroupBys: 1 };

describe('SearchBar direction', () => {
  it('leaves dir unset when empty, dir="auto" once text is typed', () => {
    render(<SearchBar def={def} prefsKey="t" state={EMPTY_VIEW_STATE} onChange={() => {}} title="T" />);
    const input = screen.getByRole('combobox');
    expect(input.hasAttribute('dir')).toBe(false);
    fireEvent.change(input, { target: { value: 'سلام' } });
    expect(input.getAttribute('dir')).toBe('auto');
    fireEvent.change(input, { target: { value: '' } });
    expect(input.hasAttribute('dir')).toBe(false);
  });
});
