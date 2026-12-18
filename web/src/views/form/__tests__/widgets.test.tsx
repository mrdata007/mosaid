// Each field widget: edit, read-only, required / invalid (plan W11 done-when).
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import '../../../i18n';
import type { FieldDef, FieldWidget, Option } from '../types';
import { FieldRow } from '../widgets';
import { PHONE_AR, compose, setValue } from './ime';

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

  describe('date (own widget, W-D4b §5)', () => {
    const langs = Object.getOwnPropertyDescriptor(Navigator.prototype, 'language');
    beforeEach(() => {
      // an en-US browser (month first): the field must still show and read dd/mm/yyyy
      Object.defineProperty(navigator, 'language', { value: 'en-US', configurable: true });
      Object.defineProperty(navigator, 'languages', { value: ['en-US'], configurable: true });
    });
    afterEach(() => {
      delete (navigator as unknown as Record<string, unknown>).language;
      delete (navigator as unknown as Record<string, unknown>).languages;
      if (langs) Object.defineProperty(Navigator.prototype, 'language', langs);
    });

    it('is a text field (no browser date picker) showing 16/12/2026 for 2026-12-16', () => {
      render(<Harness field={def('date')} initial="2026-12-16" />);
      const input = screen.getByLabelText('Client');
      expect(input).toHaveAttribute('type', 'text');
      expect(input).toHaveValue('16/12/2026');
    });

    it('16/12/2026 typed -> ISO 2026-12-16 on blur', async () => {
      render(<Harness field={def('date')} initial={null} />);
      const input = screen.getByLabelText('Client');
      await userEvent.type(input, '16/12/2026');
      expect(value()).toBeNull(); // not before leaving the field
      await userEvent.tab();
      expect(value()).toBe('2026-12-16');
      expect(input).toHaveValue('16/12/2026');
    });

    it.each([
      ['1/2/27', '2027-02-01'],
      ['16122026', '2026-12-16'],
      ['161226', '2026-12-16'],
      ['29/02/2028', '2028-02-29'],
    ])('%s -> %s (Enter commits too)', async (typed, iso) => {
      render(<Harness field={def('date')} initial={null} />);
      await userEvent.type(screen.getByLabelText('Client'), `${typed}{Enter}`);
      expect(value()).toBe(iso);
      expect(screen.getByLabelText('Client')).toHaveValue(`${iso.slice(8)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`);
    });

    it.each(['31/02/2026', '12/31/2026', '2026-12-16', 'demain', '1/13/26'])('%s is refused: value unchanged, field says why', async (typed) => {
      render(<Harness field={def('date')} initial="2026-12-01" />);
      const input = screen.getByLabelText('Client');
      await userEvent.clear(input);
      await userEvent.type(input, typed);
      await userEvent.tab();
      expect(value()).toBe('2026-12-01');
      expect(input).toHaveAttribute('aria-invalid', 'true');
      expect(screen.getByRole('alert')).toHaveTextContent('Date invalide (jj/mm/aaaa)');
    });

    it('empty is allowed where optional (value -> null)', async () => {
      render(<Harness field={def('date')} initial="2026-12-01" />);
      await userEvent.clear(screen.getByLabelText('Client'));
      await userEvent.tab();
      expect(value()).toBeNull();
      expect(screen.queryByRole('alert')).toBeNull();
    });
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
    await userEvent.click(screen.getByRole('button', { name: 'Retirer Alpha' }));
    expect(value()).toEqual(['b']);
  });

  it('names tag buttons from their visible text and keeps the original ids when a label is missing', async () => {
    const id = '00000000-0000-4000-8075-000000000001';
    render(<Harness field={def('tags')} initial={['b', id]} />);
    expect(screen.getByText('Bêta')).toBeVisible();
    expect(screen.getByText('Étiquette 2')).toBeVisible();
    expect(screen.queryByRole('button', { name: new RegExp(id) })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Retirer Étiquette 2' }));
    expect(value()).toEqual(['b']);
    await userEvent.click(screen.getByRole('button', { name: 'Retirer Bêta' }));
    expect(value()).toEqual([]);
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

// FW4 (MOS-UI-003): errors are tied to their fields
describe('widgets: errors tied to the field (FW4)', () => {
  it('an error sets aria-invalid and aria-describedby on the input, pointing at the message', () => {
    render(<Harness field={def('char')} initial="" error="required" />);
    const input = screen.getByLabelText('Client');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    const message = screen.getByRole('alert');
    expect(message).toHaveTextContent('Ce champ est obligatoire');
    expect(input.getAttribute('aria-describedby')?.split(' ')).toContain(message.id);
  });

  it('a hint is linked to its input; a blocked field draws its hint as the error and marks the input invalid', () => {
    const useHint = () => "L'ICE doit avoir 15 chiffres.";
    const { rerender } = render(<FieldRow def={def('char', { useHint })} draft={{ v: '' }} rec={null} editable error={undefined} onChange={() => undefined} />);
    let input = screen.getByLabelText('Client');
    expect(input).not.toHaveAttribute('aria-invalid');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(document.getElementById(input.getAttribute('aria-describedby')!)).toHaveTextContent("L'ICE doit avoir 15 chiffres.");
    rerender(<FieldRow def={def('char', { useHint })} draft={{ v: '' }} rec={null} editable blocked onChange={() => undefined} />);
    input = screen.getByLabelText('Client');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent("L'ICE doit avoir 15 chiffres.");
    expect(alert).toHaveClass('o-field__error');
    expect(input.getAttribute('aria-describedby')?.split(' ')).toContain(alert.id);
  });

  it('2026-12-17: a hint opens from the "i" after the label, not written under the field', async () => {
    const useHint = () => 'Vous pouvez les facturer avant qu’ils ne soient livrés.';
    render(<FieldRow def={def('char', { useHint, hintStyle: 'note' })} draft={{ v: '' }} rec={null} editable onChange={() => undefined} />);
    expect(document.querySelector('.o-field__hint')).toBeNull();
    const button = screen.getByRole('button', { name: 'Information : Client' });
    // the label is still the input's only name (the "i" sits beside it, not inside it)
    const input = screen.getByLabelText('Client');
    const panel = document.getElementById(button.getAttribute('aria-controls')!)!;
    expect(panel).toHaveTextContent('Vous pouvez les facturer');
    expect(input.getAttribute('aria-describedby')?.split(' ')).toContain(panel.id);
    expect(panel).not.toBeVisible();
    await userEvent.setup().click(button);
    expect(panel).toBeVisible();
  });

  it('2026-12-17: an invalid field keeps its hint written under it, and so does hintAlways', () => {
    const useHint = () => 'Adresse requise pour facturer.';
    const { rerender } = render(<FieldRow def={def('char', { useHint })} draft={{ v: '' }} rec={null} editable error="required" onChange={() => undefined} />);
    expect(screen.queryByRole('button', { name: /^Information/ })).toBeNull();
    expect(document.querySelector('.o-field__hint')).toHaveTextContent('Adresse requise pour facturer.');
    rerender(<FieldRow def={def('char', { useHint, hintAlways: true })} draft={{ v: '' }} rec={null} editable onChange={() => undefined} />);
    expect(screen.queryByRole('button', { name: /^Information/ })).toBeNull();
    expect(document.querySelector('.o-field__hint')).toHaveTextContent('Adresse requise pour facturer.');
  });

  it('inputMode and maxLength of the field definition reach the input (ICE: numeric, 15)', async () => {
    render(<Harness field={def('char', { inputMode: 'numeric', maxLength: 15 })} initial="" />);
    const input = screen.getByLabelText('Client');
    expect(input).toHaveAttribute('inputmode', 'numeric');
    expect(input).toHaveAttribute('maxlength', '15');
    await userEvent.type(input, '1234567890123456789');
    expect(value()).toBe('123456789012345');
  });
});

// #366: on an Android Arabic keyboard the browser composes the digits and the field must keep exactly what is in it:
// rewriting a controlled input's value while composing doubles the text. The field keeps what was typed (Arabic-Indic
// digits included); the text is read only when parsed or sent.
describe('widgets: the typed text is never rewritten while an IME composes (#366)', () => {
  it.each([
    ['phone widget', () => def('phone')],
    ['phone char field (partner forms)', () => def('char', { id: 'phone' })],
  ] as const)('%s keeps the composed text as typed', (_name, make) => {
    render(<Harness field={make()} initial="" />);
    const input = screen.getByLabelText('Client');
    compose(input, ['٧']);
    expect(value()).toBe('٧');
    setValue(input, '');
    compose(input, [PHONE_AR.slice(0, 4), PHONE_AR]);
    expect(value()).toBe(PHONE_AR);
    expect(screen.getByLabelText('Client')).toHaveValue(PHONE_AR); // ten characters, not twenty
    setValue(input, '0612345678');
    expect(value()).toBe('0612345678');
  });

  it('an ordinary char field behaves the same', () => {
    render(<Harness field={def('char')} initial="" />);
    compose(screen.getByLabelText('Client'), ['٧']);
    expect(value()).toBe('٧');
  });
});
