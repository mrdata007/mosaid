// Amounts in assistant answers: isolated in <bdi dir="ltr">; in Arabic a sentence-ending period after an
// amount is dropped so it never sits against the figures (".24 500,00 DH").
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { FormattedText } from '../AssistantPanel';

describe('FormattedText', () => {
  it('Arabic: the amount is isolated and the final period after it is dropped', () => {
    const { container } = render(
      <p>
        <FormattedText text="الرصيد المتاح: 24 500,00 DH." rtl />
      </p>,
    );
    expect(container.querySelector('bdi[dir="ltr"]')?.textContent).toBe('24 500,00 DH');
    expect(container.textContent).toBe('الرصيد المتاح: 24 500,00 DH');
  });

  it('Arabic: a period inside a sentence after an amount goes too; decimals and other text stay', () => {
    const { container } = render(
      <p>
        <FormattedText text="لديك 1 200,50 درهم. شكراً." rtl />
      </p>,
    );
    expect(container.querySelector('bdi')?.textContent).toBe('1 200,50 درهم');
    expect(container.textContent).toBe('لديك 1 200,50 درهم شكراً.');
  });

  it('French: the sentence keeps its period after the amount', () => {
    const { container } = render(
      <p>
        <FormattedText text="Solde disponible : 24 500,00 DH." />
      </p>,
    );
    expect(container.querySelector('bdi')?.textContent).toBe('24 500,00 DH');
    expect(container.textContent).toBe('Solde disponible : 24 500,00 DH.');
  });
});
