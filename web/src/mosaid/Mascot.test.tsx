import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { MASCOT_STATES, Mascot, MascotLine } from './Mascot';

describe('Mascot', () => {
  it.each(MASCOT_STATES)('%s draws the logo body and its state', (s) => {
    const { container } = render(<Mascot s={s} />);
    const svg = container.querySelector('svg.mo-mascot');
    expect(svg).toHaveAttribute('data-s', s);
    expect(svg?.querySelector('.mo-mascot__body')).not.toBeNull();
  });

  it('each state looks different', () => {
    const drawn = MASCOT_STATES.map((s) => render(<Mascot s={s} />).container.querySelector('svg')?.innerHTML);
    expect(new Set(drawn).size).toBe(MASCOT_STATES.length);
  });

  it('is decorative by default and named when given a label', () => {
    const plain = render(<Mascot />).container.querySelector('svg');
    expect(plain).toHaveAttribute('aria-hidden', 'true');
    const named = render(<Mascot label="Mosaid" />).container.querySelector('svg');
    expect(named).toHaveAttribute('role', 'img');
    expect(named).toHaveAttribute('aria-label', 'Mosaid');
    expect(named).not.toHaveAttribute('aria-hidden');
  });

  it('done uses the "done" status: a circle badge with a check', () => {
    const { container } = render(<Mascot s="done" />);
    expect(container.querySelector('.mo-mascot__badge--ok circle')).not.toBeNull();
  });

  it('under 32 px drops the pupils and side marks so it still reads', () => {
    const { container } = render(<Mascot s="listening" size={24} />);
    expect(container.querySelector('.mo-mascot__pupil')).toBeNull();
    expect(container.querySelector('.mo-mascot__waves')).toBeNull();
    expect(container.querySelector('.mo-mascot__white')).not.toBeNull();
  });

  it('from 32 to 55 px keeps the pupils but drops the side marks; from 56 px shows them', () => {
    const mid = render(<Mascot s="done" size={40} />).container;
    expect(mid.querySelector('.mo-mascot__pupil, .mo-mascot__smile')).not.toBeNull();
    expect(mid.querySelector('.mo-mascot__badge')).toBeNull();
    expect(render(<Mascot s="done" size={56} />).container.querySelector('.mo-mascot__badge')).not.toBeNull();
  });
});

describe('Mascot, voice and tones', () => {
  it('listening waves come in, speaking waves go out of the tail', () => {
    const listen = render(<Mascot s="listening" />).container;
    const speak = render(<Mascot s="speaking" />).container;
    expect(listen.querySelector('.mo-mascot__waves--in')).not.toBeNull();
    expect(listen.querySelector('.mo-mascot__waves--out')).toBeNull();
    expect(speak.querySelector('.mo-mascot__waves--out')).not.toBeNull();
    expect(speak.querySelector('.mo-mascot__waves--in')).toBeNull();
  });

  it('the pupils keep the same element across states and move by transform (so they glide)', () => {
    const { container, rerender } = render(<Mascot s="idle" />);
    const look = container.querySelector('.mo-mascot__look');
    const before = (look as SVGGElement).style.transform;
    rerender(<Mascot s="listening" />);
    expect(container.querySelector('.mo-mascot__look')).toBe(look);
    expect((look as SVGGElement).style.transform).not.toBe(before);
  });

  it.each(['brand', 'onDark', 'onBrand'] as const)('tone %s is set on the svg', (tone) => {
    const svg = render(<Mascot tone={tone} />).container.querySelector('svg');
    expect(svg).toHaveAttribute('data-tone', tone);
  });
});

describe('MascotLine', () => {
  it('announces the message politely and keeps the mascot decorative', () => {
    const { getByRole } = render(<MascotLine s="done">Facture créée</MascotLine>);
    const line = getByRole('status');
    expect(line).toHaveAttribute('aria-live', 'polite');
    expect(line).toHaveTextContent('Facture créée');
    expect(line.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
    expect(line).toHaveAttribute('data-s', 'done');
  });
});
