import { describe, expect, it } from 'vitest';
import { keepsPhoneLabel } from '../phone-label';
import type { ColumnDef } from '../types';

const col = (o: Partial<ColumnDef<unknown>>): ColumnDef<unknown> => ({ id: 'x', labelKey: 'x' as never, widget: 'text', value: () => null, ...o });

describe('several dates on one card', () => {
  it('keeps the labels on all of them', () => {
    const cols = [col({ id: 'n' }), col({ id: 'd1', widget: 'date' }), col({ id: 'd2', widget: 'date' })];
    expect(keepsPhoneLabel(cols[1]!, 1, cols)).toBe(true);
    expect(keepsPhoneLabel(cols[2]!, 2, cols)).toBe(true);
  });
  it('a single date stays bare', () => {
    const cols = [col({ id: 'n' }), col({ id: 'd1', widget: 'date' })];
    expect(keepsPhoneLabel(cols[1]!, 1, cols)).toBe(false);
  });
});

describe('keepsPhoneLabel', () => {
  it('drops the label for self-explaining values', () => {
    for (const widget of ['date', 'money', 'activity', 'badge'] as const) expect(keepsPhoneLabel(col({ widget }), 2)).toBe(false);
  });
  it('drops the label for the title and the emphasised total', () => {
    expect(keepsPhoneLabel(col({}), 0)).toBe(false);
    expect(keepsPhoneLabel(col({ emphasis: true }), 3)).toBe(false);
  });
  it('keeps the label for other fields', () => {
    expect(keepsPhoneLabel(col({ widget: 'text' }), 2)).toBe(true);
    expect(keepsPhoneLabel(col({ widget: 'phone' }), 2)).toBe(true);
  });
  it('phoneLabel opts a column back in', () => {
    expect(keepsPhoneLabel(col({ widget: 'date', phoneLabel: true }), 2)).toBe(true);
  });
});
