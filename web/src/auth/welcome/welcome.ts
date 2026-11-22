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
  const guide = role === 'owner' && ordinary
    ? import('../../onboarding/eligibility').then(async ({ fetchGuideStatus, showsGuideCard }) => {
        if (!isCurrent()) return false;
        const status = await fetchGuideStatus(transport, sessionProof);
        return status.isOwner && showsGuideCard(status);
      }).catch(() => false)
    : null;

  if (!(await claim) || !isCurrent() || typeof HTMLDialogElement.prototype.showModal !== 'function') {
    return null;
  }
  const { WelcomeDialog } = await import('./WelcomeDialog');
  return { Dialog: WelcomeDialog, guide };
}
