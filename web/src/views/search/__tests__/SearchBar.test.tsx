// RTL: the search box follows the typed text (dir="auto"); facet labels are isolated (<bdi>).
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import '../../../i18n';
import { EMPTY_VIEW_STATE } from '../../url-state';
import { SearchBar } from '../SearchBar';
import type { SearchDef } from '../model';

const def: SearchDef = { filters: [], groupBys: [], searchFields: [], defaultFilters: [], maxGroupBys: 1 };

describe('SearchBar direction', () => {
  it('sets dir="auto" on the input', () => {
    render(<SearchBar def={def} prefsKey="t" state={EMPTY_VIEW_STATE} onChange={() => {}} title="T" />);
    expect(screen.getByRole('combobox').getAttribute('dir')).toBe('auto');
  });
});
