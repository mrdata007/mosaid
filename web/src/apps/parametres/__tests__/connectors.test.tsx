// Paramètres › Assistants IA: the owner's "Connecteurs IA autorisés" switch (company.set_ai_connectors, owner + PIN +
// consent text version). The owner reads the text, ticks the assistants and "J'ai lu", turns it on (PIN), changes
// the assistants, turns it off (asked first, PIN); anyone else reads the text and why the switch is not theirs.
// The drafts switch is never drawn (read only today). French, then Arabic right to left.
import { mePermissions } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { setLanguage } from '../../../i18n';
import { appRoutes } from '../../../router';
import { companyServer } from '../../fixtures';
import { AI_CONSENT_VERSION, CONSENT_KEYS, sameVendors, turnOnInput } from '../connectors';
import { adminServer, GOOD_PIN, type AdminOptions } from '../fixtures';
import fr from '../../../i18n/fr/parametres.json';
import ar from '../../../i18n/ar/parametres.json';

const OWNER_CODES = ['users.manage', 'company.edit', 'employees.view', 'sales.view', 'sales.manage'];
const PATH = '/a/parametres/general?section=ia';

function renderAt(opts: AdminOptions & { permissions?: string[] } = {}) {
  const admin = adminServer(opts);
  const transport = fixtureTransport(
    [fixture(mePermissions, opts.permissions ?? OWNER_CODES), ...companyServer({ isOwner: opts.owner ?? true }), ...admin.entries],
    { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo' } }, ...admin.routes },
  );
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <RouterProvider router={createMemoryRouter(appRoutes(), { initialEntries: [PATH] })} />
    </SessionGate>,
  );
  return { user: userEvent.setup(), calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

async function section() {
  const heading = await screen.findByRole('heading', { name: 'Assistants IA' });
  return heading.closest('section')!;
}

async function typePin(user: ReturnType<typeof userEvent.setup>) {
  const dialog = await screen.findByRole('dialog', { name: 'Confirmez avec votre code PIN' });
  await user.type(within(dialog).getByLabelText('Code PIN (6 chiffres)'), GOOD_PIN);
  await user.click(within(dialog).getByRole('button', { name: 'Valider' }));
}

afterEach(async () => {
  await setLanguage('fr');
});

describe('turnOnInput (pure)', () => {
  it('needs at least one assistant and the text read; keeps the catalogue order; carries the consent version', () => {
    expect(turnOnInput([], true)).toBeNull();
    expect(turnOnInput(['claude'], false)).toBeNull();
    expect(turnOnInput(['chatgpt', 'claude'], true)).toEqual({ allowed: true, vendors: ['claude', 'chatgpt'], consentVersion: AI_CONSENT_VERSION });
    expect(AI_CONSENT_VERSION.length).toBeLessThanOrEqual(40);
    expect(sameVendors(['claude', 'chatgpt'], ['chatgpt', 'claude'])).toBe(true);
    expect(sameVendors(['claude'], ['claude', 'chatgpt'])).toBe(false);
  });

  it('the consent text exists in French and Arabic, Western digits only, no hosting or certification claim, never "Said"', () => {
    const texts = (cat: typeof fr) => CONSENT_KEYS.map((k) => cat.general.aiSwitch.consent[k]);
    for (const cat of [fr, ar] as (typeof fr)[]) {
      const all = [...texts(cat), ...Object.values(cat.general.aiSwitch).filter((v): v is string => typeof v === 'string')].join(' ');
      expect(texts(cat).every((s) => s.length > 0)).toBe(true);
      expect(all).not.toMatch(/[٠-٩۰-۹]/);
      expect(all).not.toMatch(/CNDP|certifi|héberg|المغرب/i);
      expect(all).not.toMatch(/\bSaid\b/);
      expect(all).toMatch(/Anthropic/);
      expect(all).toMatch(/OpenAI/);
    }
  });
});

describe('Connecteurs IA autorisés', () => {
  it('owner, off: the text, the state, no drafts switch; turning on needs a tick and "J\'ai lu", asks the PIN, stores the version', async () => {
    const { user, calls } = renderAt();
    const s = await section();
    expect(await within(s).findByText('Désactivés. Aucun assistant ne peut se connecter à Mosaid.')).toBeInTheDocument();
    expect(within(s).getByText(/Anthropic pour Claude, OpenAI pour ChatGPT/)).toBeInTheDocument();
    expect(within(s).getByText('La paie et les salaires restent hors de sa portée.')).toBeInTheDocument();
    expect(within(s).queryByText(/brouillon/i)).toBeNull();
    const on = within(s).getByRole('button', { name: 'Activer les connecteurs' });
    expect(on).toBeDisabled();
    expect(within(s).getByText('Cochez au moins un assistant.')).toBeInTheDocument();
    await user.click(within(s).getByRole('checkbox', { name: 'Claude' }));
    expect(on).toBeDisabled();
    await user.click(within(s).getByRole('checkbox', { name: "J'ai lu ce texte et j'autorise ces assistants." }));
    expect(on).toBeEnabled();
    await user.click(on);
    await typePin(user);
    await waitFor(() => expect(calls('company.set_ai_connectors')).toHaveLength(2));
    expect(calls('company.set_ai_connectors')[1]!.input).toEqual({ allowed: true, vendors: ['claude'], consentVersion: AI_CONSENT_VERSION });
    expect(await within(s).findByText(/^Activés pour\s:\sClaude\.$/)).toBeInTheDocument();
    expect(within(s).getByText(/Accord donné par Samir Démo le .*2026 \(texte connecteurs-lecture-2026-12-19\)\./)).toBeInTheDocument();
  });

  it('owner, PIN cancelled: nothing changes and it says so', async () => {
    const { user, calls } = renderAt();
    const s = await section();
    await user.click(await within(s).findByRole('checkbox', { name: 'ChatGPT' }));
    await user.click(within(s).getByRole('checkbox', { name: "J'ai lu ce texte et j'autorise ces assistants." }));
    await user.click(within(s).getByRole('button', { name: 'Activer les connecteurs' }));
    const dialog = await screen.findByRole('dialog', { name: 'Confirmez avec votre code PIN' });
    await user.click(within(dialog).getByRole('button', { name: 'Annuler' }));
    expect(await within(s).findByRole('alert')).toHaveTextContent("Code PIN non confirmé : rien n'a changé.");
    expect(calls('company.set_ai_connectors')).toHaveLength(1);
    expect(within(s).getByText('Désactivés. Aucun assistant ne peut se connecter à Mosaid.')).toBeInTheDocument();
  });

  it('owner, on: state with who and when; change the assistants (read again); turn off after a confirm, the PIN fresh', async () => {
    const { user, calls } = renderAt({
      fresh: true,
      ai: { connectorsAllowed: true, vendors: ['claude', 'chatgpt'], consentVersion: AI_CONSENT_VERSION, consentByName: 'Samir Démo', consentAt: '2026-12-01T09:00:00Z' },
    });
    const s = await section();
    expect(await within(s).findByText(/^Activés pour\s:\sClaude, ChatGPT\.$/)).toBeInTheDocument();
    expect(within(s).getByText(/Accord donné par Samir Démo le 1(er)? décembre 2026/)).toBeInTheDocument();
    // nothing changed: no save button, no "J'ai lu"
    expect(within(s).queryByRole('button', { name: 'Enregistrer les assistants' })).toBeNull();
    expect(within(s).getByRole('checkbox', { name: 'Claude' })).toBeChecked();
    await user.click(within(s).getByRole('checkbox', { name: 'ChatGPT' }));
    const save = within(s).getByRole('button', { name: 'Enregistrer les assistants' });
    expect(save).toBeDisabled();
    await user.click(within(s).getByRole('checkbox', { name: "J'ai lu ce texte et j'autorise ces assistants." }));
    await user.click(save);
    await waitFor(() => expect(calls('company.set_ai_connectors')).toHaveLength(1));
    expect(calls('company.set_ai_connectors')[0]!.input).toEqual({ allowed: true, vendors: ['claude'], consentVersion: AI_CONSENT_VERSION });
    expect(await within(s).findByText(/^Activés pour\s:\sClaude\.$/)).toBeInTheDocument();

    await user.click(within(s).getByRole('button', { name: 'Désactiver les connecteurs' }));
    const confirm = await screen.findByRole('dialog', { name: 'Désactiver les connecteurs IA ?' });
    expect(confirm).toHaveTextContent(/s'arrêtent à leur prochaine demande/);
    await user.click(within(confirm).getByRole('button', { name: 'Désactiver les connecteurs' }));
    await waitFor(() => expect(calls('company.set_ai_connectors')).toHaveLength(2));
    expect(calls('company.set_ai_connectors')[1]!.input).toEqual({ allowed: false });
    expect(await within(s).findByText('Désactivés. Aucun assistant ne peut se connecter à Mosaid.')).toBeInTheDocument();
    expect(within(s).getByText(/Dernier accord\s:\sSamir Démo/)).toBeInTheDocument();
    expect(within(s).queryByRole('button', { name: 'Désactiver les connecteurs' })).toBeNull();
  });

  it('owner, off then "Retour" in the confirm: nothing sent', async () => {
    const { user, calls } = renderAt({ fresh: true, ai: { connectorsAllowed: true, vendors: ['claude'], consentVersion: 'v', consentByName: 'Samir Démo', consentAt: '2026-12-01T09:00:00Z' } });
    const s = await section();
    await user.click(await within(s).findByRole('button', { name: 'Désactiver les connecteurs' }));
    await user.click(within(await screen.findByRole('dialog', { name: 'Désactiver les connecteurs IA ?' })).getByRole('button', { name: 'Retour' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(calls('company.set_ai_connectors')).toHaveLength(0);
  });

  it('not the owner: the text and the reason, no switch, the settings never read', async () => {
    const { calls } = renderAt({ owner: false });
    const s = await section();
    expect(await within(s).findByText('Seul le propriétaire de la société peut voir et changer ce réglage.')).toBeInTheDocument();
    expect(within(s).getByText(/relier leur propre compte Claude ou ChatGPT/)).toBeInTheDocument();
    expect(within(s).queryAllByRole('checkbox')).toHaveLength(0);
    expect(within(s).queryAllByRole('button')).toHaveLength(0);
    expect(calls('ai_connectors.settings')).toHaveLength(0);
  });

  it('a non-owner without users.manage sees the same reason (the section is everyone\'s)', async () => {
    renderAt({ owner: false, permissions: ['company.edit'] });
    const s = await section();
    expect(await within(s).findByText('Seul le propriétaire de la société peut voir et changer ce réglage.')).toBeInTheDocument();
  });

  it('Arabic, right to left: the owner reads the text, the ticks and the button in Arabic', async () => {
    await setLanguage('ar');
    renderAt();
    expect(document.documentElement.dir).toBe('rtl');
    const heading = await screen.findByRole('heading', { name: 'مساعدو الذكاء الاصطناعي' });
    const s = heading.closest('section')!;
    expect(await within(s).findByText('معطّلة. لا يمكن لأي مساعد الاتصال بـ Mosaid.')).toBeInTheDocument();
    expect(within(s).getByText(ar.general.aiSwitch.consent.leaves)).toBeInTheDocument();
    expect(within(s).getByRole('checkbox', { name: 'Claude' })).toBeInTheDocument();
    expect(within(s).getByRole('checkbox', { name: ar.general.aiSwitch.read })).toBeInTheDocument();
    expect(within(s).getByRole('button', { name: 'تفعيل الموصّلات' })).toBeDisabled();
  });

  it('Arabic, not the owner: the reason in Arabic', async () => {
    await setLanguage('ar');
    renderAt({ owner: false });
    const heading = await screen.findByRole('heading', { name: 'مساعدو الذكاء الاصطناعي' });
    expect(await within(heading.closest('section')!).findByText('وحده مالك المقاولة يمكنه رؤية هذا الإعداد وتغييره.')).toBeInTheDocument();
  });
});
