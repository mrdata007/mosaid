// Contacts of the phone: Android's own picker when the browser has it, or the .vcf file of any phone. The file is read here,
// in the browser (vcard.ts); only the useful lines are sent, in small calls. A call sent twice adds nothing twice.
import { contactSourcesImport, type ContactRow } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useRef, useState, type ChangeEvent } from 'react';
import { refreshAfterWrite, useApiClient } from '../../../api/query';
import { i18n } from '../../../i18n';
import { formatNumber0 } from '../../../i18n/format';
import { useLabel } from '../../../shell/context';
import { Dialog } from '../../../views/dialog/Dialog';
import { FilePicker } from '../../../views/form/FilePicker';
import { ErrorState } from '../../../views/states/states';
import { ck } from '../logic';
import { canPickContacts, chunkRows, decodeFile, parseVcards, pickContacts, VCARD_MAX_BYTES } from './vcard';

type Tally = { added: number; same: number; empty: number; full: number };
type Problem = 'none' | 'tooBig' | 'unreadable' | 'pickFailed';

export function ImportDialog({ onClose }: { onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const qc = useQueryClient();
  const id = useId();
  const [rows, setRows] = useState<ContactRow[] | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [sent, setSent] = useState<number | null>(null);
  const [result, setResult] = useState<Tally | null>(null);
  const running = useRef(false);
  const latest = useRef(0);
  const count = (k: string, n: number) => i18n.t(`found.import.${k}` as 'found.import.added', { ns: 'crm', count: n });

  async function send(list: ContactRow[]) {
    if (running.current || list.length === 0) return;
    running.current = true;
    setError(null);
    setSent(0);
    const sum: Tally = { added: 0, same: 0, empty: 0, full: 0 };
    try {
      let done = 0;
      for (const chunk of chunkRows(list)) {
        const r = await client.callOp(contactSourcesImport, { rows: chunk });
        for (const k of ['added', 'same', 'empty', 'full'] as const) sum[k] += r[k];
        done += chunk.length;
        setSent(done);
        if (r.full > 0) {
          sum.full += list.length - done; // the list is full: the rest would be refused too
          break;
        }
      }
      setResult(sum);
    } catch (e) {
      setError(e);
    } finally {
      running.current = false;
      setSent(null);
      void refreshAfterWrite(qc);
    }
  }

  async function onFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = ''; // the same file can be chosen again after a change
    if (!file) return;
    const turn = ++latest.current;
    setRows(null);
    setProblem(null);
    setError(null);
    if (file.size > VCARD_MAX_BYTES) return setProblem('tooBig');
    try {
      const found = parseVcards(decodeFile(new Uint8Array(await file.arrayBuffer())));
      if (turn !== latest.current) return;
      if (found.length === 0) setProblem('none');
      else setRows(found);
    } catch {
      if (turn === latest.current) setProblem('unreadable');
    }
  }

  async function onPick() {
    setProblem(null);
    setError(null);
    try {
      const picked = await pickContacts();
      if (picked.length === 0) return; // closed without a choice
      setRows(picked);
      await send(picked);
    } catch {
      setProblem('pickFailed');
    }
  }

  const busy = sent !== null;
  if (result) {
    return (
      <Dialog title={label(ck('found.import.done'))} centered compact onClose={onClose} buttons={[{ label: label(ck('found.import.see')), primary: true, onClick: onClose }]}>
        <div role="status" className="o-found-result">
          <p><strong>{count('added', result.added)}</strong></p>
          {(['same', 'empty', 'full'] as const).filter((k) => result[k] > 0).map((k) => <p key={k}>{count(k, result[k])}</p>)}
        </div>
      </Dialog>
    );
  }
  return (
    <Dialog title={label(ck('found.import.title'))} centered compact busy={busy} onClose={onClose} buttons={[
      { label: label(ck('found.import.send')), primary: true, disabled: busy || !rows, onClick: () => void send(rows ?? []) },
      { label: label('views:dialog.cancel'), disabled: busy, onClick: onClose },
    ]}>
      <div className="o-found-import">
        {canPickContacts() && (
          <div>
            <button type="button" className="o-btn o-btn--secondary" disabled={busy} onClick={() => void onPick()}>{label(ck('found.import.pick'))}</button>
            <p className="o-crm-muted">{label(ck('found.import.pickHelp'))}</p>
          </div>
        )}
        <div className="o-field">
          <label className="o-field__label" htmlFor={id}>{label(ck('found.import.file'))}</label>
          <div className="o-field__value"><FilePicker id={id} accept=".vcf,text/vcard,text/x-vcard" disabled={busy} onChange={(e) => void onFile(e)} /></div>
        </div>
        {rows && !busy && !error && <p role="status"><strong>{count('ready', rows.length)}</strong></p>}
        {busy && <p role="status"><strong>{i18n.t('found.import.sending', { ns: 'crm', done: formatNumber0(sent), total: formatNumber0(rows?.length ?? 0) })}</strong></p>}
        {problem && <p role="alert" className="o-crm-refusal">{label(ck(`found.import.${problem}`))}</p>}
        {error !== null && <ErrorState error={error} message={label(ck('found.import.stopped'))} />}
        <ul className="o-crm-muted o-found-steps">
          <li>{label(ck('found.import.iphone'))}</li>
          <li>{label(ck('found.import.android'))}</li>
        </ul>
        <p className="o-crm-muted" data-written>{label(ck('found.import.privacy'))}</p>
      </div>
    </Dialog>
  );
}
