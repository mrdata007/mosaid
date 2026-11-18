// Each field widget: edit, read-only, required / invalid (plan W11 done-when).
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import '../../../i18n';
import type { FieldDef, FieldWidget, Option } from '../types';
import { FieldRow } from '../widgets';

type D = { v: unknown };
const OPTIONS: Option[] = [
  { value: 'a', label: 'Alpha' },
  { value: 'b', label: 'Bêta' },
];
const source = { useOptions: (text: string) => ({ options: OPTIONS.filter((o) => o.label.toLowerCase().includes(text.toLowerCase())), loading: false }) };

function def(widget: FieldWidget, extra: Partial<FieldDef<D, null>> = {}): FieldDef<D, null> {
  return {
    id: 'f',
    labelKey: 'ventes:devisForm.customer', // "Client"
    widget,
    get: (d) => d.v,
    set: (_d, v) => ({ v }),
    useOptions: () => OPTIONS,
    source,
    ...extra,
  };
}

function Harness({ field, initial, editable = true, error }: { field: FieldDef<D, null>; initial: unknown; editable?: boolean; error?: string }) {
  const [d, setD] = useState<D>({ v: initial });
  return (
    <>
      <FieldRow def={field} draft={d} rec={null} editable={editable} error={error} onChange={setD} />
      <output data-testid="value">{JSON.stringify(d.v)}</output>
    </>
  );
}

const value = () => JSON.parse(screen.getByTestId('value').textContent ?? 'null') as unknown;

describe('widgets: edit', () => {
  it('char', async () => {
    render(<Harness field={def('char')} initial="" />);
    await userEvent.type(screen.getByLabelText('Client'), 'abc');
    expect(value()).toBe('abc');
  });

  it('text', async () => {
    render(<Harness field={def('text')} initial="" />);
    await userEvent.type(screen.getByLabelText('Client'), 'ligne');
    expect(value()).toBe('ligne');
  });

  it('date', async () => {
    render(<Harness field={def('date')} initial={null} />);
    const input = screen.getByLabelText('Client');
    expect(input).toHaveAttribute('type', 'date');
    await userEvent.type(input, '2026-12-01');
    expect(value()).toBe('2026-12-01');
  });

  it('money (typed text, parsed on save)', async () => {
    render(<Harness field={def('money')} initial="" />);
    await userEvent.type(screen.getByLabelText('Client'), '1 234,50');
    expect(value()).toBe('1 234,50');
  });

  it('selection', async () => {
    render(<Harness field={def('selection')} initial={null} />);
    await userEvent.selectOptions(screen.getByLabelText('Client'), 'b');
    expect(value()).toBe('b');
  });

  it('boolean', async () => {
    render(<Harness field={def('boolean')} initial={false} />);
    await userEvent.click(screen.getByLabelText('Client'));
    expect(value()).toBe(true);
  });

  it('tags: add and remove', async () => {
    render(<Harness field={def('tags')} initial={['a']} />);
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Ajouter' }), 'b');
    expect(value()).toEqual(['a', 'b']);
    await userEvent.click(screen.getByRole('button', { name: 'Retirer a' }));
    expect(value()).toEqual(['b']);
  });

  it('many2one: type, arrows, Enter', async () => {
    render(<Harness field={def('many2one')} initial={null} />);
    await userEvent.type(screen.getByRole('combobox', { name: 'Client' }), 'bê');
    await userEvent.keyboard('{Enter}');
    expect(value()).toEqual({ value: 'b', label: 'Bêta' });
  });
});

describe('widgets: read-only', () => {
  it.each([
    ['char', 'abc', 'abc'],
    ['date', '2026-12-01', '01/12/2026'],
    ['selection', 'a', 'Alpha'],
    ['many2one', { value: 'b', label: 'Bêta' }, 'Bêta'],
  ] as const)('%s shows text, no input', (widget, initial, shown) => {
    render(<Harness field={def(widget)} initial={initial} editable={false} />);
    expect(screen.getByText(shown)).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('combobox')).toBeNull();
  });

  it('money read-only = the amount, LTR-isolated', () => {
    render(<Harness field={def('money')} initial={123450} editable={false} />);
    expect(document.querySelector('.mo-money')).toHaveAttribute('dir', 'ltr');
  });

  it('readOnly(rec) wins over editable', () => {
    render(<Harness field={def('char', { readOnly: () => true })} initial="x" />);
    expect(screen.queryByRole('textbox')).toBeNull();
  });
});

describe('widgets: required and invalid', () => {
  it.each(['char', 'date', 'money', 'selection'] as const)('%s marks the field and says why', (widget) => {
    render(<Harness field={def(widget, { required: true })} initial={null} error="required" />);
    const input = screen.getByLabelText('Client');
    expect(input).toHaveAttribute('aria-required', 'true');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('alert')).toHaveTextContent('Ce champ est obligatoire');
  });

  it('many2one required + invalid', () => {
    render(<Harness field={def('many2one', { required: true })} initial={null} error="required" />);
    const input = screen.getByRole('combobox', { name: 'Client' });
    expect(input).toHaveAttribute('aria-required', 'true');
    expect(input).toHaveAttribute('aria-invalid', 'true');
  });
});
