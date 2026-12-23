// A save that got no answer, then what the person does next: what the server holds afterwards is what the screen showed at the
// click, whole document compared. The reference is the same last typing on a server that answers.
import { onlineManager } from '@tanstack/react-query';
import { act, cleanup, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { FixtureEntry } from '../../../api/transport';
import { box, CHANGED, DRAFTS, fill, open, REP_DRAFT, type Body, type Draft } from './draft-server';

type Edit = [name: string | RegExp, text: string];
interface Case { d: Draft; first: Edit; price: Edit; other?: Edit; saveName: string; saved: string; commit: string; commitName: string }
const repItem = REP_DRAFT.field.toString().replace('Quantité ', '');
const form = { saveName: 'Enregistrer', saved: 'Enregistré' };
const [quote, invoice, bill, po, receipt] = DRAFTS as [Draft, Draft, Draft, Draft, Draft];
/** A receipt is only posted with its supplier. */
const withSupplier: Draft = { ...receipt, entries: () => receipt.entries().map((e): FixtureEntry => (e.op.name !== receipt.get ? e : { op: e.op, answer: (raw) => {
  const a = e.answer(raw);
  return { ...a, body: { data: { ...(a.body as { data: Body }).data, supplierId: '00000000-0000-4000-8011-000000000001', supplierName: 'Bois du Moyen Atlas' } } };
} })) };
const CASES: Case[] = [
  { ...form, d: quote, first: ['Quantité 1', '7'], price: ['Prix unitaire 1', '4000,00'], other: ['Expiration', '28/12/2026'], commit: 'quotes.confirm', commitName: 'Confirmer' },
  { ...form, d: invoice, first: ['Quantité 1', '7'], price: ['Prix 1', '4000,00'], other: ["Date d'échéance", '28/12/2026'], commit: 'invoices.post', commitName: 'Confirmer' },
  { ...form, d: bill, first: ['Quantité 1', '7'], price: ['Hors taxes 1', '4000,00'], other: ["Date d'échéance", '28/12/2026'], commit: 'bills.confirm', commitName: 'Confirmer' },
  { ...form, d: po, first: ['Quantité 1', '7'], price: ['Prix unitaire 1', '1500,00'], other: ['Référence fournisseur', 'REF 9'], commit: 'purchase_orders.send', commitName: 'Confirmer la commande' },
  { ...form, d: withSupplier, first: ['Quantité 1', '7'], price: ['Montant TTC 1', '900,00'], other: ['Montant TTC 1', '600,00'], commit: 'receipts.post', commitName: 'Valider' },
  { d: REP_DRAFT, first: [REP_DRAFT.field, '7'], price: [`Rem. % ${repItem}`, '5'], saveName: 'Enregistrer le brouillon', saved: 'Brouillon enregistré', commit: 'rep.quote_submit', commitName: 'Envoyer au bureau' },
];
const LOST = [['never written', [false, false]], ['written the first time', [true, true]], ['written the second time', [false, true]]] as const;
const THEN = ['typed back to the old value', 'typed something else', "a line's price changed, then put back", 'given up, then another field typed', 'the same content again'] as const;

/** Without what differs from one writing to the next in the demo servers: the ids of lines written anew, null or absent, "10" or "10.000". */
const plain = (doc: Body) => JSON.parse(JSON.stringify(doc, (key, v: unknown) => (key === 'lineId' || key === 'poLineId' || v === null ? undefined : key === 'qty' ? Number(v) : v))) as Body;

const known = new Map<string, Body>();
/** The document after these edits, saved once on a server that answers. */
async function reference(c: Case, edits: Edit[]): Promise<Body> {
  const key = JSON.stringify([c.d.kind, edits.map(([n, t]) => [String(n), t])]);
  if (!known.has(key)) {
    const s = open(c.d);
    for (const [name, text] of edits) await fill(s.user, name, text);
    await click(s, c.saveName);
    await screen.findByText(c.saved);
    known.set(key, plain(s.doc()));
    cleanup();
  }
  return known.get(key)!;
}
async function click(s: ReturnType<typeof open>, name: string) {
  const button = screen.getByRole('button', { name });
  await waitFor(() => expect(button).toBeEnabled());
  await s.user.click(button);
}

afterEach(() => onlineManager.setOnline(true));

describe.each(CASES.map((c) => [c.d.kind, c] as const))('%s', (_kind, c) => {
  describe.each(LOST)('the lost save %s', (_lost, tries) => {
    for (const then of THEN) {
      if (then.startsWith('given up') && !c.other) continue;
      for (const last of [c.saveName, c.commitName]) {
        it(`${then}, ${last}`, async () => {
          const edit = then.startsWith("a line's price") ? c.price : c.first;
          const old = await original(c, edit[0]);
          const after: Edit[] = then.startsWith('typed something else') ? [[edit[0], '9']]
            : then.startsWith('the same') ? []
            : then.startsWith('given up') ? [c.other!]
            : [[edit[0], old]];
          const expected = await reference(c, then.startsWith('given up') ? after : [edit, ...after]);

          const s = open(c.d, c.commit);
          await fill(s.user, ...edit);
          s.loses(...tries);
          await click(s, c.saveName);
          await waitFor(() => expect(s.inputs(c.d.save)).toHaveLength(2), { timeout: 5000 });
          await screen.findByRole('alert');
          if (then.startsWith('given up')) {
            // still no connection: the screen goes back to the old amounts, whatever the server holds
            act(() => onlineManager.setOnline(false));
            await s.user.click(screen.getByRole('button', { name: 'Annuler les modifications' }));
            expect(await box(edit[0])).toHaveValue(old);
          }
          for (const e of after) await fill(s.user, ...e);

          await click(s, last);
          if (last === c.saveName) {
            expect(await screen.findByText(c.saved)).toBeInTheDocument();
            expect(plain(s.doc())).toEqual(expected);
          } else {
            const shown = c.d === invoice ? await answerWindow(s) : null;
            await waitFor(() => expect(s.committed()).not.toBeNull());
            expect(plain(s.committed()!)).toEqual(expected);
            // the amounts of the window are those posted, or it says they are those of the last save
            if (shown && !shown.includes('ceux du dernier enregistrement')) expect(shown).toContain(money(s.committed()!.ttcCentimes as number));
            if (shown && then !== 'typed something else' && then !== 'the same content again') expect(shown).toContain(money(s.committed()!.ttcCentimes as number));
          }
          expect(screen.queryByText(CHANGED)).toBeNull();
        }, 60_000);
      }
    }

    // another tab of the same login is another copy to the server: nothing in the request tells the two apart, nor should it
    it('someone else, or another tab, saved in between: refused, the typed text stays, nothing of theirs is touched', async () => {
      const s = open(c.d);
      await fill(s.user, ...c.first);
      s.loses(...tries);
      await click(s, c.saveName);
      await waitFor(() => expect(s.inputs(c.d.save)).toHaveLength(2), { timeout: 5000 });
      await screen.findByRole('alert');
      s.colleagueSaves();
      const theirs = { at: s.now(), doc: s.doc() };
      await fill(s.user, c.first[0], '9');
      for (let i = 0; i < 2; i += 1) {
        const reads = s.inputs(c.d.get).length;
        await click(s, c.saveName);
        await waitFor(() => expect(s.inputs(c.d.get).length).toBeGreaterThan(reads));
        expect(await screen.findByText(CHANGED)).toBeInTheDocument();
        expect(await box(c.first[0])).toHaveValue('9');
        expect({ at: s.now(), doc: s.doc() }).toEqual(theirs);
      }
    }, 60_000);
  });
});

const olds = new Map<string, string>();
/** What a box shows on the draft as it is at first. */
async function original(c: Case, name: string | RegExp): Promise<string> {
  const key = `${c.d.kind}|${String(name)}`;
  if (!olds.has(key)) {
    open(c.d);
    olds.set(key, ((await box(name)) as HTMLInputElement).value);
    cleanup();
  }
  return olds.get(key)!;
}

const money = (centimes: number) => `${(centimes / 100).toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+,)/g, ' ')} DH`;
/** The invoice asks first: the text of its window, then yes. */
async function answerWindow(s: ReturnType<typeof open>): Promise<string> {
  const dialog = await screen.findByRole('dialog');
  const text = (dialog.textContent ?? '').replace(/[\u00a0\u202f]/g, ' ');
  await s.user.click(within(dialog).getByRole('button', { name: 'Confirmer la facture' }));
  return text;
}
