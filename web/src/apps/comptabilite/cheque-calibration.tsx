import { PrintJobId, PrinterStatus, z, type instrumentBooksList, type OpOutput } from '@erp/contract';
import { useEffect, useState } from 'react';
import { useApiClient } from '../../api/query';
import { useSession } from '../../auth/session';

import { useLabel } from '../../shell/context';
import { ErrorState } from '../../views/states/states';
import type { LabelKey } from '../registry';
import { LiveChequePrint } from './cheque-live';
import { normalizeNumberText } from '../../views/form/parse';

type Status = z.output<typeof PrinterStatus>;
type Books = OpOutput<typeof instrumentBooksList>;
const key = (name: string) => ('compta:issuedCheque.' + name) as LabelKey;
const base = '/v1/instrument-print/';

export function ChequeCalibration({ books, lang }: { books: Books; lang: 'fr' | 'ar' }) {
  const label = useLabel(), client = useApiClient(), { transport } = useSession();
  const [selected, setSelected] = useState('');
  const bookId = books.some(b => b.id === selected) ? selected : books[0]?.id ?? '';
  const [printer, setPrinter] = useState('');
  const [status, setStatus] = useState<Status | null>(null);
  const [dx, setDx] = useState('0'), [dy, setDy] = useState('0');
  const [sheet, setSheet] = useState<'a4' | 'exact'>('a4');
  const [busy, setBusy] = useState(false), [error, setError] = useState<unknown>(null);
  const [preview, setPreview] = useState<{ url: string; id: string; mode: 'position' | 'scale' } | null>(null);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview.url); }, [preview]);
  function reset() { setStatus(null); setPreview(null); setError(null); }
  async function run(action: () => Promise<void>) {
    setBusy(true); setError(null);
    try { await action(); } catch (e) { setError(e); } finally { setBusy(false); }
  }
  async function lookup() {
    const result = await client.route(() => transport.post(base + 'profile', { bookId, printer }), PrinterStatus);
    setStatus(result); setDx(String(result.settings.dx / 10)); setDy(String(result.settings.dy / 10)); setSheet(result.settings.sheet);
  }
  const offsets = [dx, dy].map(v => v.trim() === '' ? NaN : Number(normalizeNumberText(v).replace(',', '.')) * 10);
  const valid = offsets.every(v => Number.isInteger(v) && Math.abs(v) <= 200 && v % 5 === 0);
  async function testSheet(mode: 'position' | 'scale') {
    if (!valid || !status) return;
    setPreview(null);
    const settings = { ...status.settings, dx: offsets[0]!, dy: offsets[1]!, sheet };
    const saved = await client.route(() => transport.post(base + 'profile/save', { bookId, printer, settings }), PrinterStatus);
    setStatus(saved);
    const job = await client.route(() => transport.post(base + 'specimen', { profileId: saved.id, mode, lang }), PrintJobId);
    const blob = await client.route(() => transport.post(base + job.id + '/pdf', {}), z.instanceof(Blob));
    setPreview({ url: URL.createObjectURL(blob), id: job.id, mode });
  }
  async function confirm() {
    if (!preview) return;
    await client.route(() => transport.post(base + preview.id + '/confirm', { checkedAgainstRealLeaf: preview.mode === 'position' }), z.strictObject({ ok: z.literal(true) }));
    setPreview(null); await lookup();
  }
  const changed = !!status && (offsets[0] !== status.settings.dx || offsets[1] !== status.settings.dy || sheet !== status.settings.sheet);
  return <><details className="o-money__row"><summary>{label(key('calibration'))}</summary>
    <fieldset disabled={busy} className="o-money">
      <label className="o-field">{label(key('formBook'))}<select value={bookId} className="o-field__input" onChange={e => { setSelected(e.target.value); reset(); }}>
        {books.map(b => <option value={b.id} key={b.id}>{[label(key(b.kind)), b.series, b.firstNumber].filter(Boolean).join(' · ')}</option>)}
      </select></label>
      <label className="o-field">{label(key('printer'))}<input className="o-field__input" value={printer} maxLength={80}
        onChange={e => { setPrinter(e.target.value); reset(); }} /></label>
      <button type="button" disabled={!bookId || !printer.trim()} onClick={() => void run(lookup)}>{label(key('loadProfile'))}</button>
      {status && <>
        <p role="status">{label(key(status.calibrated && !changed ? 'calibrated' : 'uncalibrated'))}</p>
        {status.generic && (!status.calibrated || changed) && <p role="status">{label(key(status.layout.kind === 'lcn' ? 'genericLcn' : 'genericCheque'))}</p>}
        <label className="o-field">{label(key('sheet'))}<select className="o-field__input" value={sheet}
          onChange={e => { setSheet(e.target.value === 'exact' ? 'exact' : 'a4'); setPreview(null); }}>
          <option value="a4">{label(key('a4'))}</option><option value="exact">{label(key('exact'))}</option>
        </select></label>
        <label className="o-field">{label(key('dx'))}<input dir="ltr" type="text" inputMode="decimal" className="o-field__input"
          value={dx} onChange={e => { setDx(e.target.value); setPreview(null); }} /></label>
        <label className="o-field">{label(key('dy'))}<input dir="ltr" type="text" inputMode="decimal" className="o-field__input"
          value={dy} onChange={e => { setDy(e.target.value); setPreview(null); }} /></label>
        <button type="button" disabled={!valid} onClick={() => void run(() => testSheet('scale'))}>{label(key('scale'))}</button>
        <button type="button" disabled={!valid || !status.scaleOk || sheet !== status.settings.sheet} onClick={() => void run(() => testSheet('position'))}>{label(key('position'))}</button>
      </>}
      {preview && <><a href={preview.url} target="_blank" rel="noreferrer">{label(key('actualSize'))}</a>
        <button type="button" onClick={() => void run(confirm)}>{label(key(preview.mode === 'scale' ? 'confirmScale' : 'confirmPosition'))}</button></>}
      {error != null && <ErrorState error={error} />}
    </fieldset>
  </details>
    {bookId && <LiveChequePrint key={bookId} bookId={bookId} kind={books.find(b => b.id === bookId)!.kind}
      profile={changed ? null : status}/>}
  </>;
}
