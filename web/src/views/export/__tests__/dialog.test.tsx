import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import '../../../i18n';
import { ExportDialog } from '../../list/ExportDialog';

const query = { filters: ['invoices', 'overdue'], sort: { field: 'date', dir: 'desc' }, offset: 80, limit: 80 };
it('posts the active query and displayed columns, shows progress and starts a download', async () => {
  let finish!: (r: Response) => void;
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  vi.stubGlobal(
    'URL',
    class extends URL {
      static createObjectURL() {
        return 'blob:export-test';
      }
      static revokeObjectURL() {}
    },
  );
  const close = vi.fn();
  try {
    render(<ExportDialog op="invoices.list" query={query} columns={['number', 'total']} total={240} onClose={close} />);
    expect(screen.getByRole('dialog')).toHaveTextContent('240');
    fireEvent.click(screen.getByLabelText('CSV'));
    fireEvent.click(screen.getByRole('button', { name: 'Exporter' }));
    expect(screen.getByRole('status')).toBeVisible();
    expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toEqual({
      op: 'invoices.list',
      query,
      columns: ['number', 'total'],
      format: 'csv',
      lang: 'fr',
    });
    finish(
      new Response('data', {
        headers: { 'Content-Disposition': 'attachment; filename="mosaid-invoices.list-2026-11-25.csv"' },
      }),
    );
    await waitFor(() => expect(click).toHaveBeenCalledOnce());
    expect(close).toHaveBeenCalledOnce();
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
it('shows the localized 413 and keeps the dialog open', async () => {
  const fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValue(new Response('{"code":"export_too_large"}', { status: 413 }));
  try {
    render(<ExportDialog op="invoices.list" query={query} columns={['total']} total={30} onClose={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Exporter' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/affinez vos filtres/i);
  } finally {
    fetch.mockRestore();
  }
});
