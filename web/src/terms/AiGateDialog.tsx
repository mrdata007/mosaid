// The AI pop-up's window (ai-gate.tsx), a lazy chunk: the owner "Activer" (PIN) / "Plus tard" with the published
// ai_data version's pop-up text; anyone else "Demandez au gérant…"; nothing published yet "pas encore disponible".
import '../i18n/ns/views';
import { TERMS_ACCEPT_PATH, TermsAcceptAnswer, type TermsLangValue, type TermsPendingAnswerValue } from '@erp/contract';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSession } from '../auth/session';
import { withStepUp } from '../auth/step-up';
import { Dialog } from '../views/dialog/Dialog';
import { TermsMarkdown } from './markdown';

export function AiGateDialog({ answer, onLater, onActivated }: { answer: TermsPendingAnswerValue; onLater: () => void; onActivated: () => void }) {
  const { t, i18n } = useTranslation('auth');
  const s = useSession();
  const lang: TermsLangValue = i18n.language === 'ar' ? 'ar' : 'fr';
  const doc = answer.docs.find((d) => d.kind === 'ai_data');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [reading, setReading] = useState(false);

  if (!answer.isOwner || !doc) {
    return (
      <Dialog title={t('aiGate.title')} onClose={onLater} centered buttons={[{ label: t('aiGate.ok'), primary: true, onClick: onLater }]}>
        <p className="mo-ai-gate__text">{answer.isOwner ? t('aiGate.notYet') : t('aiGate.askOwner')}</p>
      </Dialog>
    );
  }

  const text = doc.texts[lang];
  const activate = () => {
    if (busy) return;
    setBusy(true);
    setError(false);
    withStepUp(s, () =>
      s.client.route(() => s.transport.post(TERMS_ACCEPT_PATH, { kind: doc.kind, version: doc.version, lang, sha256: text.sha256 }), TermsAcceptAnswer),
    ).then(onActivated, () => {
      setBusy(false);
      setError(true);
    });
  };

  return (
    <Dialog
      title={t('aiGate.title')}
      onClose={onLater}
      centered
      buttons={[
        { label: t('aiGate.activate'), primary: true, disabled: busy, onClick: activate },
        { label: t('aiGate.later'), disabled: busy, onClick: onLater },
      ]}
    >
      <div className="mo-ai-gate" lang={lang} dir={lang === 'ar' ? 'rtl' : 'ltr'}>
        <p className="mo-ai-gate__text">{text.popup}</p>
        {reading ? (
          <div className="mo-ai-gate__body mo-terms__body">
            <TermsMarkdown text={text.body} />
          </div>
        ) : (
          <button type="button" className="o-btn o-btn--link" onClick={() => setReading(true)}>
            {t('aiGate.read')}
          </button>
        )}
        {error && (
          <p className="mo-auth__error" role="alert">
            {t('aiGate.error')}
          </p>
        )}
      </div>
    </Dialog>
  );
}
