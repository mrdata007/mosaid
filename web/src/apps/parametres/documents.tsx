// Paramètres › Documents acceptés (1130): whether voice and AI are open for the company (the owner's acceptance of
// the AI data text), who accepted which document and when (the owner: everyone; anyone else: their own), and every
// published text, readable in French or Arabic. The owner can accept the AI data text here after "Pas maintenant"
// at sign-in. Nothing here edits a text: a new text is a new version, published by Mosaid.
import '../../i18n/ns/parametres';
import './parametres.css';
import '../../terms/terms.css';
import {
  TERMS_ACCEPT_PATH,
  TermsAcceptAnswer,
  termsOverview,
  termsText,
  type OpOutput,
  type TermsKindValue,
  type TermsLangValue,
} from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { opKey, useApiClient, useOp } from '../../api/query';
import { useSession } from '../../auth/session';
import { withStepUp } from '../../auth/step-up';
import { useAiGateMarkOn } from '../../terms/ai-gate';
import { Breadcrumbs } from '../../shell/ActionPage';
import { formatDateValue } from '../../views/list/widgets';
import { TermsMarkdown } from '../../terms/markdown';
import { CheckIcon, LockIcon } from '../../views/icons';
import { ControlPanel } from '../../views/ControlPanel';
import { InfoHint } from '../../views/info/InfoHint';
import { Empty, ErrorState, Loading, useToast } from '../../views/states/states';

type OverviewData = OpOutput<typeof termsOverview>;
const META_SEP = ' · ';
type Open = { kind: TermsKindValue; version: number; lang: TermsLangValue; canAccept: boolean };

export function DocumentsAcceptedPage() {
  const { t, i18n } = useTranslation('parametres');
  const q = useOp(termsOverview, {});
  const uiLang: TermsLangValue = i18n.language === 'ar' ? 'ar' : 'fr';
  const [open, setOpen] = useState<Open | null>(null);

  let body;
  if (q.isPending) body = <Loading />;
  else if (q.isError) body = <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  else body = <Overview data={q.data} uiLang={uiLang} onOpen={setOpen} />;

  return (
    <div className="o-form-view mo-docs" data-bureau="form">
      <ControlPanel start={<Breadcrumbs crumbs={[{ label: t('menu.documents-acceptes') }]} />} />
      <div className="o-content">
        <div className="mo-docs__sheet">
          {open ? <TextView open={open} onClose={() => setOpen(null)} /> : body}
        </div>
      </div>
    </div>
  );
}

function Overview({ data, uiLang, onOpen }: { data: OverviewData; uiLang: TermsLangValue; onOpen: (o: Open) => void }) {
  const { t } = useTranslation('parametres');
  const latestAi = data.documents.find((d) => d.kind === 'ai_data' && d.latest);
  const kindLabel = (k: TermsKindValue) => t(`terms.kind.${k}`);
  // one line per (kind, version), in the person's language
  const docs = data.documents.filter((d) => d.lang === uiLang);
  return (
    <>
      <div className="o-form-banner mo-docs__ai" role="status" data-tone={data.aiDataOn ? 'success' : 'info'}>
        {data.aiDataOn ? <CheckIcon /> : <LockIcon />}
        <p className="mo-docs__ai-text">{data.aiDataOn ? t('terms.aiOn') : data.isOwner ? t('terms.aiOffOwner') : t('terms.aiOff')}</p>
        {!data.aiDataOn && data.isOwner && latestAi && (
          <button
            type="button"
            className="o-btn o-btn--primary mo-docs__ai-go"
            onClick={() => onOpen({ kind: 'ai_data', version: latestAi.version, lang: uiLang, canAccept: true })}
          >
            {t('terms.readAiData')}
          </button>
        )}
      </div>

      <section className="o-settings__section">
        <h2 className="o-settings__h2" id="accepted-docs">{data.isOwner ? t('terms.acceptances') : t('terms.acceptancesMine')}</h2>
        {data.acceptances.length === 0 ? (
          <Empty title={t('terms.noAcceptance')} />
        ) : (
          <table className="o-list mo-docs__table" aria-labelledby="accepted-docs" data-mobile-rows>
            <thead>
              <tr>
                {data.isOwner && <th scope="col" className="mo-docs__person">{t('terms.colPerson')}</th>}
                <th scope="col">{t('terms.colDocument')}</th>
                <th scope="col" className="mo-docs__version">{t('terms.colVersion')}</th>
                <th scope="col" className="mo-docs__lang">{t('terms.colLang')}</th>
                <th scope="col" className="mo-docs__date">{t('terms.colDate')}</th>
              </tr>
            </thead>
            <tbody>
              {data.acceptances.map((a) => (
                <tr key={a.userId + a.kind + String(a.version)}>
                  {data.isOwner && <td data-rank="2" data-caption={t('terms.colPerson')}><bdi>{a.name}</bdi></td>}
                  <td data-rank="1">{kindLabel(a.kind)}</td>
                  <td data-rank="3" data-caption={t('terms.colVersion')}><bdi dir="ltr">{a.version}</bdi></td>
                  <td data-rank="4" data-caption={t('terms.colLang')}><bdi>{t(`terms.lang.${a.lang}`)}</bdi></td>
                  <td data-rank="5" data-caption={t('terms.colDate')}><bdi dir="ltr">{formatDateValue(a.acceptedAt)}</bdi></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="o-settings__section">
        <div className="mo-docs__head">
          <h2 className="o-settings__h2">{t('terms.documents')}</h2>
          <InfoHint label={t('terms.documents')}>{t('terms.documentsHelp')}</InfoHint>
        </div>
        {docs.length === 0 && <p role="status">{t('emptyDocs')}</p>}
        <ul className="mo-docs__list">
          {docs.map((d) => (
            <li key={d.kind + String(d.version)} className="mo-docs__item">
              <span className="mo-docs__title">{kindLabel(d.kind)}</span>
              <span className="mo-docs__meta">
                {[
                  t('terms.version', { n: d.version }),
                  d.latest ? t('terms.current') : t('terms.old'),
                  ...(d.draft ? [t('terms.draft')] : []),
                  d.requiredFor === 'owner' ? t('terms.forOwner') : t('terms.forMember'),
                ].join(META_SEP)}
              </span>
              <button type="button" className="o-btn o-btn--secondary" onClick={() => onOpen({ kind: d.kind, version: d.version, lang: uiLang, canAccept: false })}>
                {t('terms.read')}
              </button>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}

function TextView({ open, onClose }: { open: Open; onClose: () => void }) {
  const { t } = useTranslation('parametres');
  const [lang, setLang] = useState<TermsLangValue>(open.lang);
  const q = useOp(termsText, { kind: open.kind, version: open.version, lang });
  const client = useApiClient();
  const session = useSession();
  const markAiOn = useAiGateMarkOn();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  const accept = () => {
    if (!q.data || busy) return;
    setBusy(true);
    setError(false);
    const body = { kind: q.data.kind, version: q.data.version, lang: q.data.lang, sha256: q.data.sha256 };
    // ai_data opens the AI / voice wall: the owner's PIN of the last hour (step-up dialog when older)
    withStepUp(session, () => client.route(() => session.transport.post(TERMS_ACCEPT_PATH, body), TermsAcceptAnswer)).then(
      () => {
        toast.success(t('terms.accepted'));
        if (body.kind === 'ai_data') markAiOn();
        void queryClient.invalidateQueries({ queryKey: opKey(termsOverview, {}) });
        onClose();
      },
      () => {
        setBusy(false);
        setError(true);
      },
    );
  };

  return (
    <div className="mo-docs__text">
      <div className="mo-docs__text-bar">
        <button type="button" className="o-btn o-btn--secondary" onClick={onClose}>
          {t('terms.close')}
        </button>
        <div className="mo-docs__langs" role="group" aria-label={t('terms.colLang')}>
          {(['fr', 'ar'] as const).map((l) => (
            <button key={l} type="button" lang={l === 'ar' ? 'ar' : undefined} className="o-btn o-btn--link" aria-pressed={lang === l} onClick={() => setLang(l)}>
              {t(`terms.lang.${l}`)}
            </button>
          ))}
        </div>
      </div>
      {q.isPending ? (
        <Loading />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : (
        <article className="mo-terms__doc mo-docs__doc" lang={lang} dir={lang === 'ar' ? 'rtl' : 'ltr'}>
          <h2 className="mo-terms__title">{q.data.title}</h2>
          <div className="mo-terms__body">
            <TermsMarkdown text={q.data.body} />
          </div>
        </article>
      )}
      {open.canAccept && q.data && (
        <div className="mo-terms__actions">
          {error && (
            <p className="o-form-banner" role="alert" data-tone="danger">
              {t('terms.acceptError')}
            </p>
          )}
          <button type="button" className="o-btn o-btn--primary mo-terms__accept" disabled={busy} aria-busy={busy || undefined} onClick={accept}>
            {t('terms.accept')}
          </button>
        </div>
      )}
    </div>
  );
}
