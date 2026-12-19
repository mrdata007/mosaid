// Paramètres › Assistants IA: the owner's "Connecteurs IA autorisés" switch (company.set_ai_connectors, owner + PIN +
// consent text version). The owner reads the text, ticks the assistants and "J'ai lu", turns it on (PIN), changes
// the assistants, turns it off (asked first, PIN); anyone else reads the text and why the switch is not theirs.
// The drafts switch is never drawn (read only today). French, then Arabic right to left.
import { mePermissions } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { setLanguage } from '../../../i18n';
import { appRoutes } from '../../../router';
import { companyServer } from '../../fixtures';
import { AI_CONSENT_VERSION, AI_VENDORS, CONNECT_STEPS, CONSENT_KEYS, MCP_ADDRESS, sameVendors, turnOnInput, VENDOR_CONNECT_URL } from '../connectors';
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

  it('the connect guide: the address and the providers\' documented pages, https; FR and AR steps, Western digits, no claims, never "Said"', () => {
    expect(MCP_ADDRESS).toBe('https://mcp.mosaid.ma/mcp');
    expect(VENDOR_CONNECT_URL).toEqual({ claude: 'https://claude.ai/customize/connectors', chatgpt: 'https://chatgpt.com/plugins' });
    for (const cat of [fr, ar] as (typeof fr)[]) {
      const c = cat.general.aiSwitch.connect;
      const texts = [c.title, c.intro, c.newTab, c.address, c.copy, c.copied, c.copyFailed, ...AI_VENDORS.flatMap((v) => [c[v].open, c[v].plan, ...CONNECT_STEPS.map((k) => c[v][k])])];
      expect(texts.every((s) => s.length > 0)).toBe(true);
      const all = texts.join(' ');
      expect(all).not.toMatch(/[٠-٩۰-۹]/);
      expect(all).not.toMatch(/CNDP|certifi|héberg|المغرب|garanti|مضمون|نضمن/i);
      expect(all).not.toMatch(/\bSaid\b/);
      expect(all).toMatch(/PIN/);
    }
  });
});

describe('Connecter à Claude / ChatGPT (once on)', () => {
  const ON = { connectorsAllowed: true, consentVersion: AI_CONSENT_VERSION, consentByName: 'Samir Démo', consentAt: '2026-12-01T09:00:00Z' };

  it('on for both: each assistant has its button (provider page, new tab, noopener), three steps, the address and the plan note', async () => {
    renderAt({ ai: { ...ON, vendors: ['claude', 'chatgpt'] } });
    const s = await section();
    const claude = await within(s).findByRole('group', { name: 'Relier Claude à Mosaid' });
    const link = within(claude).getByRole('link', { name: /^Connecter à Claude/ });
    expect(link).toHaveAttribute('href', 'https://claude.ai/customize/connectors');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link.getAttribute('rel')).toMatch(/\bnoopener\b/);
    expect(link).toHaveAccessibleName("Connecter à Claude (s'ouvre dans un nouvel onglet)");
    expect(within(claude).getAllByRole('listitem')).toHaveLength(3);
    expect(within(claude).getByText(/« Add custom connector »/)).toBeInTheDocument();
    expect(within(claude).getByText('https://mcp.mosaid.ma/mcp')).toBeInTheDocument();
    expect(within(claude).getByText(/offres Free \(un seul connecteur\), Pro, Max/)).toBeInTheDocument();

    const chatgpt = within(s).getByRole('group', { name: 'Relier ChatGPT à Mosaid' });
    const link2 = within(chatgpt).getByRole('link', { name: /^Connecter à ChatGPT/ });
    expect(link2).toHaveAttribute('href', 'https://chatgpt.com/plugins');
    expect(link2).toHaveAttribute('target', '_blank');
    expect(link2.getAttribute('rel')).toMatch(/\bnoopener\b/);
    expect(within(chatgpt).getByText(/« Add custom MCP server »/)).toBeInTheDocument();
    expect(within(chatgpt).getByText('https://mcp.mosaid.ma/mcp')).toBeInTheDocument();
    expect(within(chatgpt).getByText(/Business et Enterprise\/Edu/)).toBeInTheDocument();
    // still no drafts switch
    expect(within(s).queryByText(/brouillon/i)).toBeNull();
  });

  it('"Copier l\'adresse" puts the address on the clipboard and says so; a refused clipboard says to copy by hand', async () => {
    const { user } = renderAt({ ai: { ...ON, vendors: ['claude'] } });
    const s = await section();
    const claude = await within(s).findByRole('group', { name: 'Relier Claude à Mosaid' });
    const write = vi.spyOn(navigator.clipboard, 'writeText');
    await user.click(within(claude).getByRole('button', { name: "Copier l'adresse" }));
    expect(write).toHaveBeenCalledWith('https://mcp.mosaid.ma/mcp');
    expect(await within(claude).findByRole('status')).toHaveTextContent('Adresse copiée.');
    write.mockRejectedValueOnce(new Error('denied'));
    await user.click(within(claude).getByRole('button', { name: "Copier l'adresse" }));
    expect(await within(claude).findByText("Copie impossible : sélectionnez l'adresse et copiez-la à la main.")).toBeInTheDocument();
    write.mockRestore();
  });

  it('on for Claude only: no ChatGPT guide', async () => {
    renderAt({ ai: { ...ON, vendors: ['claude'] } });
    const s = await section();
    expect(await within(s).findByRole('link', { name: /^Connecter à Claude/ })).toBeInTheDocument();
    expect(within(s).queryByRole('link', { name: /Connecter à ChatGPT/ })).toBeNull();
  });

  it('off: nothing to connect, no address', async () => {
    renderAt();
    const s = await section();
    await within(s).findByText('Désactivés. Aucun assistant ne peut se connecter à Mosaid.');
    expect(within(s).queryAllByRole('link')).toHaveLength(0);
    expect(within(s).queryByText(MCP_ADDRESS)).toBeNull();
  });

  it('turning on (PIN) brings the guide of the ticked assistant', async () => {
    const { user } = renderAt();
    const s = await section();
    await user.click(await within(s).findByRole('checkbox', { name: 'ChatGPT' }));
    await user.click(within(s).getByRole('checkbox', { name: "J'ai lu ce texte et j'autorise ces assistants." }));
    await user.click(within(s).getByRole('button', { name: 'Activer les connecteurs' }));
    await typePin(user);
    expect(await within(s).findByRole('link', { name: /^Connecter à ChatGPT/ })).toHaveAttribute('href', 'https://chatgpt.com/plugins');
    expect(within(s).queryByRole('link', { name: /Connecter à Claude/ })).toBeNull();
  });

  it('Arabic: the button and the steps in Arabic, the address left to right', async () => {
    await setLanguage('ar');
    renderAt({ ai: { ...ON, vendors: ['claude'] } });
    const heading = await screen.findByRole('heading', { name: 'مساعدو الذكاء الاصطناعي' });
    const s = heading.closest('section')!;
    const link = await within(s).findByRole('link', { name: /^الربط بـ Claude/ });
    expect(link).toHaveAttribute('href', 'https://claude.ai/customize/connectors');
    expect(link).toHaveAttribute('target', '_blank');
    expect(within(s).getByText(ar.general.aiSwitch.connect.claude.step2)).toBeInTheDocument();
    expect(within(s).getByText(MCP_ADDRESS)).toHaveAttribute('dir', 'ltr');
    expect(within(s).getByRole('button', { name: 'نسخ العنوان' })).toBeInTheDocument();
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
