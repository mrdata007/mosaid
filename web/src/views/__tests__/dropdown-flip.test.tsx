// UI sweep A (2026-12-11): a menu opened from a button near the window edge (the "Actions" button of a record on a phone)
// opens from the other side of its button instead of running off the screen.
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Dropdown } from '../Dropdown';

function open(rect: { left: number; right: number }, align: 'start' | 'end' = 'start') {
  Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: 390 });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return (this.getAttribute('role') === 'menu' ? { ...rect, top: 0, bottom: 10, width: rect.right - rect.left, height: 10, x: rect.left, y: 0, toJSON: () => ({}) } : new DOMRect()) as DOMRect;
  });
  render(
    <Dropdown label="Actions" button="Actions" align={align}>
      {() => <button role="menuitem">Corriger le nom</button>}
    </Dropdown>,
  );
}

const origClientWidth = Object.getOwnPropertyDescriptor(document.documentElement, 'clientWidth');
const origInnerHeight = Object.getOwnPropertyDescriptor(window, 'innerHeight');
const origScrollIntoView = Element.prototype.scrollIntoView;

afterEach(() => {
  vi.restoreAllMocks();
  if (origClientWidth) Object.defineProperty(document.documentElement, 'clientWidth', origClientWidth);
  if (origInnerHeight) Object.defineProperty(window, 'innerHeight', origInnerHeight);
  Element.prototype.scrollIntoView = origScrollIntoView;
});

describe('Dropdown stays inside the window', () => {
  it('a start-aligned menu that leaves the window on the right opens from the end of its button', async () => {
    open({ left: 271, right: 429 });
    await userEvent.click(screen.getByRole('button', { name: 'Actions' }));
    expect(screen.getByRole('menu')).toHaveAttribute('data-flip', 'end');
  });

  it('an end-aligned menu that leaves the window on the left opens from the start of its button', async () => {
    open({ left: -40, right: 120 }, 'end');
    await userEvent.click(screen.getByRole('button', { name: 'Actions' }));
    expect(screen.getByRole('menu')).toHaveAttribute('data-flip', 'start');
  });

  it('a menu that fits is left alone', async () => {
    open({ left: 20, right: 180 });
    await userEvent.click(screen.getByRole('button', { name: 'Actions' }));
    expect(screen.getByRole('menu')).not.toHaveAttribute('data-flip');
  });

  it('BUG-051: sizes max height to remaining viewport, marks scrollable overflow, and scrolls focused item on ArrowDown', async () => {
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 520 });
    Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: 390 });
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return (this.getAttribute('role') === 'menu' ? { left: 10, right: 200, top: 88, bottom: 488, width: 190, height: 400, x: 10, y: 88, toJSON: () => ({}) } : new DOMRect()) as DOMRect;
    });
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    render(
      <Dropdown label="Sections" button="Menu">
        {() => (
          <>
            <button role="menuitem">Un</button>
            <button role="menuitem">Deux</button>
          </>
        )}
      </Dropdown>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Sections' }));
    const menu = screen.getByRole('menu');
    expect(menu.style.getPropertyValue('--menu-max-h')).toBe('420px');
    Object.defineProperty(menu, 'scrollHeight', { configurable: true, value: 600 });
    Object.defineProperty(menu, 'clientHeight', { configurable: true, value: 300 });
    Object.defineProperty(menu, 'scrollTop', { configurable: true, writable: true, value: 0 });
    menu.dispatchEvent(new Event('scroll'));
    expect(menu).toHaveAttribute('data-scroll-more');
    menu.scrollTop = 298;
    menu.dispatchEvent(new Event('scroll'));
    expect(menu).not.toHaveAttribute('data-scroll-more');
    scrollIntoView.mockClear();
    await userEvent.keyboard('{ArrowDown}');
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
  });

  it('clamps a wide menu inside <main> with --menu-shift when flipping would still overflow', async () => {
    Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: 1280 });
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.tagName === 'MAIN') return { left: 274, right: 1258, top: 109, bottom: 631, width: 984, height: 522, x: 274, y: 109, toJSON: () => ({}) } as DOMRect;
      if (this.getAttribute('role') === 'menu') {
        return this.dataset.flip === 'start'
          ? ({ left: 744, right: 1370, top: 235, bottom: 392, width: 626, height: 157, x: 744, y: 235, toJSON: () => ({}) } as DOMRect)
          : ({ left: 162, right: 788, top: 235, bottom: 392, width: 626, height: 157, x: 162, y: 235, toJSON: () => ({}) } as DOMRect);
      }
      return new DOMRect();
    });
    render(
      <main>
        <Dropdown label="Filtres" button="Filtres" align="end">
          {() => <button role="menuitem">À facturer</button>}
        </Dropdown>
      </main>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Filtres' }));
    const menu = screen.getByRole('menu');
    expect(menu).not.toHaveAttribute('data-flip');
    expect(menu.style.getPropertyValue('--menu-shift')).toBe('120px');
  });

  it('uses ancestor <main> bounds for role="dialog" without self-matching', async () => {
    Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: 1280 });
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.tagName === 'MAIN') return { left: 274, right: 1258, top: 109, bottom: 631, width: 984, height: 522, x: 274, y: 109, toJSON: () => ({}) } as DOMRect;
      if (this.getAttribute('role') === 'dialog') {
        return this.dataset.flip === 'end'
          ? ({ left: 480, right: 1160, top: 235, bottom: 392, width: 680, height: 157, x: 480, y: 235, toJSON: () => ({}) } as DOMRect)
          : ({ left: 700, right: 1380, top: 235, bottom: 392, width: 680, height: 157, x: 700, y: 235, toJSON: () => ({}) } as DOMRect);
      }
      return new DOMRect();
    });
    render(
      <main>
        <Dropdown label="Recherche" button="Recherche" role="dialog">
          {() => <input aria-label="Filtre" />}
        </Dropdown>
      </main>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Recherche' }));
    const panel = screen.getByRole('dialog');
    expect(panel).toHaveAttribute('data-flip', 'end');
    expect(panel.style.getPropertyValue('--menu-shift')).toBe('');
  });
});

describe('Dropdown in a table row (M1)', () => {
  it('opens in the top layer, under its button, so the table cannot cut it', async () => {
    const show = vi.fn();
    HTMLElement.prototype.showPopover = show;
    try {
      render(
        <table><tbody><tr><td>
          <Dropdown label="Options" button="...">{() => <button role="menuitem">Modifier</button>}</Dropdown>
        </td></tr></tbody></table>,
      );
      await userEvent.click(screen.getByRole('button', { name: 'Options' }));
      const menu = screen.getByRole('menu', { hidden: true });
      expect(show).toHaveBeenCalled();
      expect((menu as { popover?: string }).popover).toBe('manual');
      expect(menu.style.position).toBe('fixed');
      expect(menu).not.toHaveAttribute('data-flip');
    } finally {
      delete (HTMLElement.prototype as { showPopover?: unknown }).showPopover;
    }
  });
});
