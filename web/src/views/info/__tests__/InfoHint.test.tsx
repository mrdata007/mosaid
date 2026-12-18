// The app's one "i" (Ali 2026-12-17): opens on a tap or the keyboard, closes on Escape, a tap outside or a second tap,
// gives the focus back to the button, is wired for screen readers, and is placed inside the window (LTR and RTL).
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import '../../../i18n';
import { i18n } from '../../../i18n';
import { InfoHint, InfoLabel, placeInfoPanel } from '../InfoHint';

const TEXT = 'Vous pouvez les facturer avant qu’ils ne soient livrés.';

function setup() {
  render(
    <div>
      <h2>
        Politique de facturation
        <InfoHint label="Politique de facturation">{TEXT}</InfoHint>
      </h2>
      <button type="button">Ailleurs</button>
    </div>,
  );
  const button = screen.getByRole('button', { name: 'Information : Politique de facturation' });
  const panel = document.getElementById(button.getAttribute('aria-controls')!)!;
  return { button, panel, user: userEvent.setup() };
}

afterEach(() => {
  document.documentElement.dir = 'ltr';
});

describe('InfoHint', () => {
  it('is a closed button named after what it explains, its text linked for screen readers', () => {
    const { button, panel } = setup();
    expect(button).toHaveAttribute('type', 'button');
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(panel).toHaveTextContent(TEXT);
    expect(button.getAttribute('aria-describedby')).toBe(panel.id);
    expect(button).toHaveAccessibleDescription(TEXT);
    expect(panel).not.toBeVisible();
  });

  it('opens on a tap and closes on a second tap', async () => {
    const { button, panel, user } = setup();
    await user.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'true');
    expect(panel).toBeVisible();
    await user.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(panel).not.toBeVisible();
  });

  it('opens with Enter and Space; Escape closes it and the focus stays on the button', async () => {
    const { button, panel, user } = setup();
    await user.tab();
    expect(button).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(panel).toBeVisible();
    await user.keyboard('{Escape}');
    expect(panel).not.toBeVisible();
    expect(button).toHaveFocus();
    await user.keyboard(' ');
    expect(panel).toBeVisible();
  });

  it('Escape closes only the pop-up, not what is around it (a dialog listening on its parent)', async () => {
    let outerEscapes = 0;
    render(
      <div onKeyDown={(e) => e.key === 'Escape' && (outerEscapes += 1)}>
        <InfoHint label="Champ">Texte</InfoHint>
      </div>,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Information : Champ' }));
    await user.keyboard('{Escape}');
    expect(outerEscapes).toBe(0);
    // closed: the next Escape belongs to the dialog again
    await user.keyboard('{Escape}');
    expect(outerEscapes).toBe(1);
  });

  it('a tap outside closes it without taking the focus back', async () => {
    const { button, panel, user } = setup();
    await user.click(button);
    expect(panel).toBeVisible();
    // a tap inside the panel keeps it open
    fireEvent.pointerDown(panel);
    expect(panel).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Ailleurs' }));
    expect(panel).not.toBeVisible();
    expect(screen.getByRole('button', { name: 'Ailleurs' })).toHaveFocus();
  });

  it('reads in Arabic', async () => {
    i18n.addResourceBundle('ar', 'common', (await import('../../../i18n/ar/common.json')).default, true, true);
    await i18n.changeLanguage('ar');
    try {
      render(<InfoHint label="سياسة الفوترة">نص</InfoHint>);
      expect(screen.getByRole('button', { name: 'معلومات: سياسة الفوترة' })).toBeInTheDocument();
    } finally {
      await i18n.changeLanguage('fr');
    }
  });

  it('InfoLabel: the words then the "i"', () => {
    render(<InfoLabel text="Rôles" info="Ce que chaque rôle peut faire." />);
    const label = document.querySelector('.o-info-label')!;
    expect(label.firstChild?.textContent).toBe('Rôles');
    expect(screen.getByRole('button', { name: 'Information : Rôles' })).toHaveAccessibleDescription('Ce que chaque rôle peut faire.');
  });
});

describe('placeInfoPanel', () => {
  function place(rect: Partial<DOMRect>, size = { w: 300, h: 80 }, view = { w: 375, h: 812 }) {
    Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: view.w });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: view.h });
    const at = document.createElement('button');
    const panel = document.createElement('div');
    document.body.append(at, panel);
    at.getBoundingClientRect = () => ({ left: 0, right: 0, top: 0, bottom: 0, width: 20, height: 20, x: 0, y: 0, toJSON: () => ({}), ...rect }) as DOMRect;
    Object.defineProperty(panel, 'offsetWidth', { configurable: true, value: size.w });
    Object.defineProperty(panel, 'offsetHeight', { configurable: true, value: size.h });
    placeInfoPanel(panel, at);
    at.remove();
    panel.remove();
    return panel.style;
  }

  it('LTR: starts at the button, above it (the field under the label stays in view), pushed back inside the window', () => {
    expect(place({ left: 40, right: 60, top: 400, bottom: 420 })).toMatchObject({ left: '40px', top: 'auto', bottom: '416px' });
    // a button near the end edge of a 375 px phone: 375 - 300 - 8
    expect(place({ left: 340, right: 360, top: 100, bottom: 120 }).left).toBe('67px');
  });

  it('RTL: ends at the button (its right edge) and never leaves the window', () => {
    document.documentElement.dir = 'rtl';
    expect(place({ left: 320, right: 340, top: 100, bottom: 120 }).left).toBe('40px');
    // near the left edge in Arabic: kept 8 px in
    expect(place({ left: 10, right: 30, top: 100, bottom: 120 }).left).toBe('8px');
  });

  it('opens above the button when there is room, else below it', () => {
    expect(place({ left: 40, right: 60, top: 770, bottom: 790 })).toMatchObject({ top: 'auto', bottom: '46px' });
    // a title at the top of the window: no room above
    expect(place({ left: 40, right: 60, top: 30, bottom: 50 })).toMatchObject({ top: '54px', bottom: 'auto' });
  });
});
