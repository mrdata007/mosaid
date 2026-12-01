import { PvReceipt } from '@erp/contract';
import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useApiClient } from '../../api/query';
import { useSession } from '../../auth/session';
import { ApiFailure } from '../../api/errors';
import { DateInput } from '../../views/form/DateInput';
import { FilePicker } from '../../views/form/FilePicker';
import '../../views/form/form.css';
import '../../views/form/formbar.css';
import type { Notice } from './notices';

export function PvUpload({ notice }: { notice: Notice }) {
  const { t } = useTranslation('marches');
  const [open, setOpen] = useState(false);
  return open ? (
    <UploadForm notice={notice} />
  ) : (
    <button type="button" className="o-btn o-btn--secondary" onClick={() => setOpen(true)}>
      {t('pv.upload')}
    </button>
  );
}

function UploadForm({ notice }: { notice: Notice }) {
  const { t } = useTranslation('marches');
  const { transport } = useSession();
  const client = useApiClient();
  const [file, setFile] = useState<File | null>(null);
  const [lot, setLot] = useState(String(notice.lots[0]?.lotNo ?? 1));
  const [date, setDate] = useState('');
  const [region, setRegion] = useState('');
  const [estimate, setEstimate] = useState('');
  const [category, setCategory] = useState('');
  const [result, setResult] = useState('');
  const [busy, setBusy] = useState(false);
  const ids = useId();
  const pending = useRef(false);
  const replay = useRef<{ file: File; meta: string; id: string } | null>(null);
  async function send() {
    if (!file || pending.current) return;
    if (file.size > 12 * 1024 * 1024 || file.size === 0) {
      setResult(t('pv.size'));
      return;
    }
    if (!transport.upload) {
      setResult(t('pv.unavailable'));
      return;
    }
    const meta = new URLSearchParams({ noticeId: notice.id, lot });
    if (date) meta.set('award_date', date);
    if (region.trim()) meta.set('region', region.trim());
    if (category) meta.set('category', category);
    if (estimate.trim()) {
      meta.set('estimate', estimate.trim().replace(/\s/g, '').replace(',', '.'));
      meta.set('basis', 'TTC');
    }
    const key = meta.toString();
    if (replay.current?.file !== file || replay.current.meta !== key)
      replay.current = { file, meta: key, id: crypto.randomUUID() };
    meta.set('clientEventId', replay.current.id);
    pending.current = true;
    setBusy(true);
    setResult('');
    try {
      const answer = await client.route(() => transport.upload!('/tenders/ingest-pv-file?' + meta.toString(), file), PvReceipt);
      setResult(t(answer.publication.verification.status === 'MATCH' ? 'pv.verified' : 'pv.review'));
    } catch (error) {
      setResult(
        t(error instanceof ApiFailure && error.code === 'procurement_document_invalid' ? 'pv.invalid' : 'pv.unavailable'),
      );
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  const selected = notice.lots.find((l) => String(l.lotNo) === lot);
  // G2: the app's fields (label above, French / Arabic file picker, date typed jj/mm/aaaa and sent ISO)
  return (
    <div>
      <fieldset className="o-formbar" disabled={busy}>
        <legend>{t('pv.upload')}</legend>
        <div className="o-field" data-size="wide">
          <label className="o-field__label" htmlFor={`${ids}-file`}>
            {t('pv.file')}
          </label>
          <FilePicker
            id={`${ids}-file`}
            accept="application/pdf,text/html,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,.pdf,.html,.htm,.doc,.docx"
            onChange={(e) => {
              setFile(e.target.files?.[0] ?? null);
              setResult('');
            }}
          />
        </div>
        {notice.lots.length > 0 && (
          <div className="o-field" data-size="short">
            <label className="o-field__label" htmlFor={`${ids}-lot`}>
              {t('pv.lot')}
            </label>
            <select id={`${ids}-lot`} className="o-field__input" value={lot} onChange={(e) => setLot(e.target.value)}>
              {notice.lots.map((l) => (
                <option key={l.lotNo} value={l.lotNo}>
                  {l.lotNo}
                </option>
              ))}
            </select>
          </div>
        )}
        {!(selected ? selected.estimateCentimes : notice.estimateCentimes) && (
          <div className="o-field" data-size="list">
            <label className="o-field__label" htmlFor={`${ids}-est`}>
              {t('pv.estimate')}
            </label>
            <input id={`${ids}-est`} className="o-field__input" inputMode="decimal" dir="ltr" value={estimate} onChange={(e) => setEstimate(e.target.value)} />
          </div>
        )}
        {!(selected?.nature ?? notice.nature) && (
          <div className="o-field" data-size="list">
            <label className="o-field__label" htmlFor={`${ids}-cat`}>
              {t('pv.category')}
            </label>
            <select id={`${ids}-cat`} className="o-field__input" value={category} onChange={(e) => setCategory(e.target.value)}>
              <option value="" />
              {(['travaux', 'fournitures', 'services'] as const).map((n) => (
                <option key={n} value={n.toUpperCase()}>
                  {t(`nature.${n}` as const)}
                </option>
              ))}
            </select>
          </div>
        )}
        <div className="o-field" data-size="date">
          <label className="o-field__label" htmlFor={`${ids}-date`}>
            {t('pv.date')}
          </label>
          <DateInput id={`${ids}-date`} value={date || null} placeholder="hint" onChange={(iso) => setDate(iso ?? '')} />
        </div>
        <div className="o-field" data-size="list">
          <label className="o-field__label" htmlFor={`${ids}-region`}>
            {t('pv.region')}
          </label>
          <input id={`${ids}-region`} className="o-field__input" value={region} onChange={(e) => setRegion(e.target.value)} />
        </div>
        <div className="o-formbar__actions">
          <button type="button" className="o-btn o-btn--primary" disabled={!file} onClick={() => void send()}>
            {t('pv.submit')}
          </button>
        </div>
      </fieldset>
      <p role="status">{result}</p>
    </div>
  );
}
