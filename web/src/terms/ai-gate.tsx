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
import { withArabic } from '../i18n';
import type { TermsPendingAnswerValue } from '@erp/contract';
import { createContext, lazy, Suspense, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';

// The window itself is a lazy chunk (it reads the views catalogue): nothing of it in the first load.
const AiGateDialog = lazy(() => withArabic(import('./AiGateDialog')).then((m) => ({ default: m.AiGateDialog })));

export interface AiGateOptions {
  /** "Plus tard" (or closing the window): what still happens without AI (e.g. the paper is sent, typed in by hand). */
  later?: () => void;
}
type Guard = (run: () => void, opts?: AiGateOptions) => void;

const AiGateContext = createContext<{ guard: Guard; markOn: () => void; closed: boolean } | null>(null);

/** Wrap an AI feature's click: runs at once when AI is on, else the pop-up first. */
export function useAiGate(): Guard {
  const ctx = useContext(AiGateContext);
  return ctx?.guard ?? ((run) => run());
}

/**
 * The AI wall is closed now: the owner has not accepted the latest 'ai_data' text (the click would open the pop-up).
 * False outside the provider or when the gate could not ask the server (as the guard, which then runs the feature).
 */
export function useAiGateClosed(): boolean {
  return useContext(AiGateContext)?.closed ?? false;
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
  const closed = answer !== null && !answer.aiDataOn;
  const value = useMemo(() => ({ guard, markOn, closed }), [guard, markOn, closed]);
  return (
    <AiGateContext.Provider value={value}>
      {children}
      {pending && answer && (
        <Suspense fallback={null}>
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
        </Suspense>
      )}
    </AiGateContext.Provider>
  );
}
