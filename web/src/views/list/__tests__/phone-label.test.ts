import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { isLead, keepsPhoneLabel, phoneLine, speaksForItself } from '../phone-label';
import type { ColumnDef } from '../types';

const col = (o: Partial<ColumnDef<unknown>>): ColumnDef<unknown> => ({ id: 'x', labelKey: 'x' as never, widget: 'text', value: () => null, ...o });

describe('phoneLine: nothing is pushed onto the title / reference slots', () => {
  const cols = [col({ id: 'customer', widget: 'avatar' }), col({ id: 'number', strong: true }), col({ id: 'total', widget: 'money', emphasis: true }), col({ id: 'status', widget: 'badge' }), col({ id: 'date', widget: 'date' })];
  it('title, reference and total keep their named slots (no own line)', () => {
    expect(phoneLine(cols[0]!, 0, cols)).toBeUndefined();
    expect(phoneLine(cols[1]!, 1, cols)).toBeUndefined();
    expect(phoneLine(cols[2]!, 2, cols)).toBeUndefined();
  });
  it('the date takes its own quiet line, a labelled column none', () => {
    expect(phoneLine(cols[4]!, 4, cols)).toBe('quiet');
    expect(phoneLine(col({ widget: 'phone' }), 3, cols)).toBeUndefined();
  });
  it('the css stays low in specificity and names no column', () => {
    const css = readFileSync(resolve(__dirname, '../phone-cards.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css).toContain(':where(');
    expect(css).not.toContain('data-col');
  });
});

describe('compact cards', () => {
  it('only a figure in the second place stands beside the name', () => {
    expect(isLead(col({ widget: 'money' }), 1)).toBe(true);
    expect(isLead(col({ widget: 'number' }), 1)).toBe(true);
    expect(isLead(col({ widget: 'money' }), 2)).toBe(false);
    expect(isLead(col({ widget: 'date' }), 1)).toBe(false);
  });
  it('a chip and the record date need no label; another date or amount keeps it', () => {
    expect(speaksForItself(col({ widget: 'badge' }), 3)).toBe(true);
    expect(speaksForItself(col({ id: 'date', widget: 'date' }), 3)).toBe(true);
    expect(speaksForItself(col({ id: 'dueDate', widget: 'date' }), 3)).toBe(false);
    expect(speaksForItself(col({ widget: 'money' }), 4)).toBe(false);
  });
});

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
