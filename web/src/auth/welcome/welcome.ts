import { onboardingWelcomeOnce } from '@erp/contract';
import { opPath, request } from '../../api/client';
import type { Transport } from '../../api/transport';
import { SESSION_PROOF_HEADER, type WebSession } from '../web-api';

// A replayed effect can rejoin the claim. Only the winner downloads the presentation.
const claims = new WeakMap<object, Promise<boolean>>();
type Role = NonNullable<WebSession['welcomeRole']>;

export interface WelcomeProps {
  displayName?: string;
  role: Role;
  onDismiss: () => void;
}

export async function prepareWelcome(identity: object, transport: Transport, sessionProof: string, role: Role, ordinary: boolean, isCurrent: () => boolean) {
  // Optional calls cannot trigger a login, step-up or plan dialog, including after a session switch.
  let claim = claims.get(identity);
  if (!claim) {
    const op = onboardingWelcomeOnce;
    claim = request(() => transport.post(opPath(op), {}, { [SESSION_PROOF_HEADER]: sessionProof }), op.output, true)
      .then(({ show }) => show);
    claims.set(identity, claim);
  }
  let guide = false;
  if (role === 'owner' && ordinary) {
    void import('../../onboarding/eligibility').then(async ({ fetchGuideStatus, showsGuideCard }) => {
      if (!isCurrent()) return;
      const status = await fetchGuideStatus(transport, sessionProof);
      guide = isCurrent() && status.isOwner && showsGuideCard(status);
    }).catch(() => undefined);
  }
  if (!(await claim) || !isCurrent() || typeof HTMLDialogElement.prototype.showModal !== 'function') {
    return null;
  }
  const { WelcomeDialog } = await import('./WelcomeDialog');
  return { Dialog: WelcomeDialog, openGuide: () => guide };
}
