import { PvReceipt, tendersBidPriceHelp } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useApiClient } from '../../api/query';
import { useSession } from '../../auth/session';
import { ApiFailure } from '../../api/errors';
import { badDateIn } from '../../lib/bad-date';
import { DateInput } from '../../views/form/DateInput';
import { FilePicker } from '../../views/form/FilePicker';
import '../../views/form/form.css';
import '../../views/form/formbar.css';
import type { Tender } from './logic';
import type { Notice } from './notices';

export interface PvUploadProps {
  notice?: Notice;
  tender?: Tender;
  standalone?: boolean;
  /** Show the form at once: the caller already has its own button. */
  startOpen?: boolean;
}

export function PvUpload({ notice, tender, standalone = false, startOpen = false }: PvUploadProps) {
  const { t } = useTranslation('marches');
  const [open, setOpen] = useState(startOpen);
  return open ? (
    <UploadForm notice={notice} tender={tender} standalone={standalone} />
  ) : (
    <button type="button" className="o-btn o-btn--secondary" onClick={() => setOpen(true)}>
      {t('pv.upload')}
    </button>
  );
}

function UploadForm({ notice, tender, standalone }: PvUploadProps) {
  const { t } = useTranslation('marches');
  const { transport } = useSession();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const lots = notice?.lots ?? tender?.lots ?? [];
  const [file, setFile] = useState<File | null>(null);
  const [lot, setLot] = useState(String(lots[0]?.lotNo ?? 1));
  const [refConsultation, setRefConsultation] = useState(tender?.portalRef ?? '');
  const [orgAcronyme, setOrgAcronyme] = useState(tender?.portalOrg ?? '');
  const [date, setDate] = useState('');
  const [region, setRegion] = useState(tender?.place ?? '');
  const [estimate, setEstimate] = useState('');
  const [category, setCategory] = useState(tender ? tender.nature.toUpperCase() : '');
  const [result, setResult] = useState('');
  const [busy, setBusy] = useState(false);
  const ids = useId();
  const pending = useRef(false);
  const replay = useRef<{ file: File; meta: string; id: string } | null>(null);

  const selectedLot = lots.find((l) => String(l.lotNo) === lot);
  const hasKnownEstimate = Boolean(
    selectedLot ? selectedLot.estimateCentimes : (notice?.estimateCentimes ?? tender?.estimateCentimes),
  );
  const hasKnownNature = Boolean(
    (notice ? (notice.lots.find((l) => String(l.lotNo) === lot)?.nature ?? notice.nature) : tender?.nature),
  );
  const needsPortalKey = !notice && !(tender?.portalUrl || (tender?.portalRef && tender?.portalOrg));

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
    const meta = new URLSearchParams({ lot });
    if (notice) {
      meta.set('noticeId', notice.id);
    } else {
      if (tender?.portalUrl) meta.set('consultation_url', tender.portalUrl);
      if (refConsultation.trim()) meta.set('ref_consultation', refConsultation.trim());
      if (orgAcronyme.trim()) meta.set('org_acronyme', orgAcronyme.trim());
      const estCentimes = selectedLot?.estimateCentimes ?? tender?.estimateCentimes ?? null;
      if (!estimate.trim() && estCentimes !== null && estCentimes > 0) {
        meta.set('estimate', (estCentimes / 100).toFixed(2));
        meta.set('basis', 'TTC');
      }
    }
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
      await queryClient.invalidateQueries({ queryKey: [tendersBidPriceHelp.name] });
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
        {(standalone || needsPortalKey) && (
          <>
            <div className="o-field" data-size="list">
              <label className="o-field__label" htmlFor={`${ids}-ref`}>
                {t('pv.ref')}
              </label>
              <input
                id={`${ids}-ref`}
                className="o-field__input"
                dir="ltr"
                value={refConsultation}
                onChange={(e) => setRefConsultation(e.target.value)}
              />
            </div>
            <div className="o-field" data-size="list">
              <label className="o-field__label" htmlFor={`${ids}-org`}>
                {t('pv.org')}
              </label>
              <input
                id={`${ids}-org`}
                className="o-field__input"
                dir="ltr"
                value={orgAcronyme}
                onChange={(e) => setOrgAcronyme(e.target.value)}
              />
            </div>
          </>
        )}
        {lots.length > 0 && (
          <div className="o-field" data-size="short">
            <label className="o-field__label" htmlFor={`${ids}-lot`}>
              {t('pv.lot')}
            </label>
            <select id={`${ids}-lot`} className="o-field__input" value={lot} onChange={(e) => setLot(e.target.value)}>
              {lots.map((l) => (
                <option key={l.lotNo} value={l.lotNo}>
                  {l.lotNo}
                </option>
              ))}
            </select>
          </div>
        )}
        {!hasKnownEstimate && (
          <div className="o-field" data-size="list">
            <label className="o-field__label" htmlFor={`${ids}-est`}>
              {t('pv.estimate')}
            </label>
            <input id={`${ids}-est`} className="o-field__input" inputMode="decimal" dir="ltr" value={estimate} onChange={(e) => setEstimate(e.target.value)} />
          </div>
        )}
        {!hasKnownNature && (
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
          <DateInput id={`${ids}-date`} value={date || null} formatHint onChange={(iso) => setDate(iso ?? '')} />
        </div>
        <div className="o-field" data-size="list">
          <label className="o-field__label" htmlFor={`${ids}-region`}>
            {t('pv.region')}
          </label>
          <input id={`${ids}-region`} className="o-field__input" value={region} onChange={(e) => setRegion(e.target.value)} />
        </div>
        <div className="o-formbar__actions">
          <button type="button" className="o-btn o-btn--primary" disabled={!file} onClick={(e) => { if (!badDateIn(e.currentTarget.closest('fieldset'))) void send(); }}>
            {t('pv.submit')}
          </button>
        </div>
      </fieldset>
      <p role="status">{result}</p>
    </div>
  );
}
