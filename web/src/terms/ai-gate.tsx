// The AI pop-up (1130-1131): while the company's AI / voice wall is closed (the owner has not accepted the latest
// 'ai_data' text), a click on an AI feature (the inbox reading of a sent paper, "Parler à Mosaid IA", the text
// assistant, the tender reading / advice) opens a small window instead of a refusal:
//   - the owner: "Activer l'assistant IA ?", the pop-up text of the published 'ai_data' version (hashed with it),
//     "Lire le texte", "Activer" (accepts 'ai_data' in the language shown, with the owner's PIN of the last hour:
//     the usual step-up) and "Plus tard";
//   - anyone else: "Demandez au gérant d'activer l'assistant IA.";
//   - no 'ai_data' text published yet: "L'assistant IA n'est pas encore disponible."
// The database refuses anyway (ai_data_not_accepted): this only says it before the click fails.
// Outside the provider (screens rendered alone in tests) or when the gate could not ask the server, the feature runs.
import { TERMS_ACCEPT_PATH, TermsAcceptAnswer, type TermsLangValue, type TermsPendingAnswerValue } from '@erp/contract';
import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useSession } from '../auth/session';
import { withStepUp } from '../auth/step-up';
import { Dialog } from '../views/dialog/Dialog';
import { TermsMarkdown } from './markdown';

export interface AiGateOptions {
  /** "Plus tard" (or closing the window): what still happens without AI (e.g. the paper is sent, typed in by hand). */
  later?: () => void;
}
type Guard = (run: () => void, opts?: AiGateOptions) => void;

const AiGateContext = createContext<{ guard: Guard; markOn: () => void } | null>(null);

/** Wrap an AI feature's click: runs at once when AI is on, else the pop-up first. */
export function useAiGate(): Guard {
  const ctx = useContext(AiGateContext);
  return ctx?.guard ?? ((run) => run());
}

/** After the owner accepted 'ai_data' elsewhere (Paramètres › Documents acceptés): no more pop-up. */
export function useAiGateMarkOn(): () => void {
  const ctx = useContext(AiGateContext);
  return ctx?.markOn ?? (() => undefined);
}

interface Pending {
  run: () => void;
  later?: () => void;
}

export function AiGateProvider({
  answer,
  onAnswer,
  children,
}: {
  answer: TermsPendingAnswerValue | null;
  onAnswer: (a: TermsPendingAnswerValue) => void;
  children: ReactNode;
}) {
  const [pending, setPending] = useState<Pending | null>(null);
  const guard = useCallback<Guard>(
    (run, opts) => {
      if (answer === null || answer.aiDataOn) {
        run();
        return;
      }
      setPending({ run, ...(opts?.later ? { later: opts.later } : {}) });
    },
    [answer],
  );
  const markOn = useCallback(() => {
    if (answer && !answer.aiDataOn) onAnswer({ ...answer, aiDataOn: true, docs: answer.docs.filter((d) => d.kind !== 'ai_data') });
  }, [answer, onAnswer]);
  const value = useMemo(() => ({ guard, markOn }), [guard, markOn]);
  return (
    <AiGateContext.Provider value={value}>
      {children}
      {pending && answer && (
        <AiGateDialog
          answer={answer}
          onLater={() => {
            setPending(null);
            pending.later?.();
          }}
          onActivated={() => {
            markOn();
            setPending(null);
            pending.run();
          }}
        />
      )}
    </AiGateContext.Provider>
  );
}

function AiGateDialog({ answer, onLater, onActivated }: { answer: TermsPendingAnswerValue; onLater: () => void; onActivated: () => void }) {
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
