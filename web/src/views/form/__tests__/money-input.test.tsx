// UI sweep A (2026-12-11): the amount box is grouped while not edited; what is sent stays the raw typed text.
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import '../../../i18n';
import { MoneyInput } from '../widgets';

function Harness({ onDraft }: { onDraft: (v: string) => void }) {
  const [v, setV] = useState('1481481,47');
  return (
    <>
      <MoneyInput aria-label="Montant" value={v} onText={(t) => { setV(t); onDraft(t); }} />
      <button>autre</button>
    </>
  );
}

describe('MoneyInput', () => {
  it('shows the grouped amount at rest and the raw text while editing, sending the raw text', async () => {
    const drafts: string[] = [];
    render(<Harness onDraft={(t) => drafts.push(t)} />);
    const box = screen.getByLabelText('Montant') as HTMLInputElement;
    expect(box.value.replace(/\s/g, ' ')).toBe('1 481 481,47');
    await userEvent.click(box);
    expect(box.value).toBe('1481481,47');
    await userEvent.type(box, '0');
    expect(drafts.at(-1)).toBe('1481481,470');
    await userEvent.click(screen.getByText('autre'));
    expect(drafts.every((d) => !/\s/.test(d))).toBe(true);
  });
});
