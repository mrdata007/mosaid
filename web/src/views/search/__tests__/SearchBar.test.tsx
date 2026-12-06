// RTL: the search box follows the typed text (dir="auto"); facet labels are isolated (<bdi>).
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import '../../../i18n';
import { EMPTY_VIEW_STATE } from '../../url-state';
import { SearchBar, textDir } from '../SearchBar';
import type { SearchDef } from '../model';

const def: SearchDef = { filters: [], groupBys: [], searchFields: [], defaultFilters: [], maxGroupBys: 1 };

describe('SearchBar direction', () => {
  it('textDir reads the first strong character', () => {
    expect(textDir('Rechercher…')).toBe('ltr');
    expect(textDir('…بحث')).toBe('rtl');
    expect(textDir('…')).toBeUndefined();
  });

  it('empty box follows the placeholder language, dir="auto" once text is typed', () => {
    render(<SearchBar def={def} prefsKey="t" state={EMPTY_VIEW_STATE} onChange={() => {}} title="T" />);
    const input = screen.getByRole('combobox');
    expect(input.getAttribute('dir')).toBe(textDir(input.getAttribute('placeholder') ?? ''));
    fireEvent.change(input, { target: { value: 'سلام' } });
    expect(input.getAttribute('dir')).toBe('auto');
    fireEvent.change(input, { target: { value: '' } });
    expect(input.getAttribute('dir')).toBe(textDir(input.getAttribute('placeholder') ?? ''));
  });
});
