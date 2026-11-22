import { PvReceipt } from '@erp/contract';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useApiClient } from '../../api/query';
import { useSession } from '../../auth/session';
import { ApiFailure } from '../../api/errors';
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
  return (
    <div>
      <fieldset disabled={busy}>
        <legend>{t('pv.upload')}</legend>
        <label>
          {t('pv.file')}
          <input
            type="file"
            accept="application/pdf,text/html,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,.pdf,.html,.htm,.doc,.docx"
            onChange={(e) => {
              setFile(e.target.files?.[0] ?? null);
              setResult('');
            }}
          />
        </label>
        {notice.lots.length > 0 && (
          <label>
            {t('pv.lot')}
            <select value={lot} onChange={(e) => setLot(e.target.value)}>
              {notice.lots.map((l) => (
                <option key={l.lotNo} value={l.lotNo}>
                  {l.lotNo}
                </option>
              ))}
            </select>
          </label>
        )}
        {!(selected ? selected.estimateCentimes : notice.estimateCentimes) && (
          <label>
            {t('pv.estimate')} <input inputMode="decimal" value={estimate} onChange={(e) => setEstimate(e.target.value)} />
          </label>
        )}
        {!(selected?.nature ?? notice.nature) && (
          <label>
            {t('pv.category')}
            <select value={category} onChange={(e) => setCategory(e.target.value)}>
              <option value="" />
              {(['travaux', 'fournitures', 'services'] as const).map((n) => (
                <option key={n} value={n.toUpperCase()}>
                  {t(`nature.${n}` as const)}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          {t('pv.date')} <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </label>
        <label>
          {t('pv.region')} <input value={region} onChange={(e) => setRegion(e.target.value)} />
        </label>
        <button type="button" className="o-btn o-btn--primary" disabled={!file} onClick={() => void send()}>
          {t('pv.submit')}
        </button>
      </fieldset>
      <p role="status">{result}</p>
    </div>
  );
}
