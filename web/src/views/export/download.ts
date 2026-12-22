import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiFailure, failureFromAnswer } from '../../api/errors';
import { apiBase } from '../../api/transport';
import { useOptionalSession } from '../../auth/session';
import { withStepUp } from '../../auth/step-up';
import { currentLanguage } from '../../i18n';
import { errorKey } from '../states/states';

type Kind = 'list' | 'report' | 'accountant';
async function download(kind: Kind, body: object) {
  const res = await fetch(apiBase() + '/v1/export/' + kind, {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { 'X-Mosaid-Web': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...body, lang: currentLanguage() }),
  });
  if (!res.ok) throw failureFromAnswer(res.status, await res.json().catch(() => null));
  const name = /filename="(mosaid-[\w.-]+\.(?:xlsx|csv|pdf))"/.exec(res.headers.get('Content-Disposition') ?? '')?.[1];
  if (!name) throw new ApiFailure(res.status, 'bad_answer');
  const url = URL.createObjectURL(await res.blob());
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
  }
}

export function useExport() {
  const session = useOptionalSession(),
    { t } = useTranslation('common');
  const [busy, setBusy] = useState(false),
    [message, setMessage] = useState('');
  async function start(kind: Kind, body: object) {
    if (busy) return false;
    setBusy(true);
    setMessage('');
    try {
      const run = () => download(kind, body);
      if (kind === 'accountant' && session) await withStepUp(session, run);
      else await run();
      return true;
    } catch (err) {
      if (err instanceof ApiFailure && err.code === 'no_session') session?.onSignedOut();
      const code = err instanceof ApiFailure ? err.code : 'network';
      setMessage(code === 'export_too_large' || code === 'export_unavailable' ? t(`errors.${code}`) : t(errorKey(err) as 'errors.generic'));
      return false;
    } finally {
      setBusy(false);
    }
  }
  return { start, busy, message };
}
