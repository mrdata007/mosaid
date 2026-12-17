import { mePermissions } from '@erp/contract';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import { ShellConfigProvider } from '../../../shell/context';
import { ScannerSheet } from '../BarcodeScanner';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ScannerSheet keyboard focus trap and Escape (BUG-028)', () => {
  it('cycles Tab inside the modal and closes on Escape even when focus starts on the sheet container', async () => {
    const onClose = vi.fn();
    const transport = fixtureTransport([fixture(mePermissions, ['stock.view'])], {
      'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
    });
    render(
      <SessionGate transport={transport} queryClient={createQueryClient()}>
        <ShellConfigProvider>
          <button type="button">Fond</button>
          <ScannerSheet title="Scanner un article" qtyToggle apply={async () => ({ tone: 'ok', text: 'OK' })} onClose={onClose} />
        </ShellConfigProvider>
      </SessionGate>,
    );

    const dialog = await screen.findByRole('dialog', { name: 'Scanner un article' });
    const closeBtn = screen.getByRole('button', { name: 'Fermer le scanner' });
    const doneBtn = screen.getByRole('button', { name: 'Terminé' });
    await waitFor(() => expect(closeBtn).toHaveFocus());

    // Forward Tab from the last tabbable element wraps back to the first inside the dialog.
    doneBtn.focus();
    fireEvent.keyDown(window, { key: 'Tab' });
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(closeBtn).toHaveFocus();

    // Backward Shift+Tab from the first tabbable element wraps to the last inside the dialog.
    fireEvent.keyDown(window, { key: 'Tab', shiftKey: true });
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(doneBtn).toHaveFocus();

    // Escape closes even when focus is on the modal wrapper itself.
    dialog.focus();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
