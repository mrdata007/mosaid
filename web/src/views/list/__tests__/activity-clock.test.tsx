import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import '../../../i18n';
import { ActivityClock } from '../ActivityClock';

describe('ActivityClock (verdict W12-W14 §5 a)', () => {
  it.each([
    ['overdue', 'Activité en retard'],
    ['today', "Activité aujourd'hui"],
    ['planned', 'Activité planifiée'],
    ['none', 'Aucune activité planifiée'],
  ])('%s: data-state drives the colour, the name says the state', (state, name) => {
    render(<ActivityClock state={state} className="x" />);
    const clock = screen.getByRole('img', { name });
    expect(clock).toHaveAttribute('data-state', state);
    expect(clock).toHaveClass('o-activity-clock', 'x');
    expect(clock.querySelector('svg')).not.toBeNull();
  });

  it.each([
    ['overdue', 'En retard'],
    ['today', "Aujourd'hui"],
    ['planned', 'Prévue'],
  ])('%s: written beside the clock in short words, which a column can show whole', (state, words) => {
    const { container } = render(<ActivityClock state={state} written />);
    expect(container.querySelector('.o-activity-text')).toHaveTextContent(words);
  });

  it.each([null, undefined, 'late', 3])('%s: not one of the four states -> nothing drawn (no guessed colour)', (state) => {
    const { container } = render(<ActivityClock state={state} />);
    expect(container).toBeEmptyDOMElement();
  });
});
