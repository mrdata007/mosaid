// UX-01 (/profil phone stacking) and UX-09 (Owner default = Accueil, phone navbar declutter + Profile menu
// Theme/Activités, dir="auto" company name, desktop sidebar scrollIntoView + /apps active highlight).
import { accountGet, activitiesMine, activitiesMySummary, mePermissions, ownerTransferGet, planStatus } from '@erp/contract';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '../../api/query';
import { fixture, fixtureTransport, type FixtureEntry } from '../../api/transport';
import { companyServer, PLAN_ACTIVE } from '../../apps/fixtures';
import { SessionGate } from '../../auth/SessionGate';
import { setLanguage } from '../../i18n';
import '../../i18n';
import { writePref } from '../../lib/prefs';
import { appRoutes } from '../../router';
import { ShellConfigProvider, type ViewRenderers } from '../context';
import { ProfilePage } from '../ProfilePage';

const QUOTE_ID = '00000000-0000-4000-8000-000000000501';
const TYPE_ID = '00000000-0000-4000-8000-000000000600';

const OWNER_PERMS = ['users.manage', 'sales.view', 'partners.view', 'attendance.draft', 'attendance.approve', 'employees.view'];

const MOCK_VIEWS: ViewRenderers = {
  list: () => <div data-testid="mock-list-view">list</div>,
};

function stubViewport(phone: boolean) {
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      matches: phone && (query.includes('30em') || query.includes('48em') || query.includes('64em')),
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
      onchange: null,
    })),
  );
}

function renderShell(
  path: string,
  opts: {
    perms?: string[];
    isOwner?: boolean;
    phone?: boolean;
    extraOps?: FixtureEntry[];
  } = {},
) {
  stubViewport(opts.phone ?? false);
  const perms = opts.perms ?? ['sales.view'];
  const ops: FixtureEntry[] = [
    fixture(mePermissions, perms),
    fixture(planStatus, { ...PLAN_ACTIVE, isOwner: opts.isOwner ?? false }),
    ...companyServer({ isOwner: opts.isOwner ?? false }),
    ...(opts.extraOps ?? []),
  ];
  const transport = fixtureTransport(ops, {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Nadia Patron' } },
  });
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  const user = userEvent.setup();
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider views={MOCK_VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { router, user };
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  delete document.documentElement.dataset.theme;
  if (!HTMLDialogElement.prototype.showModal) {
    HTMLDialogElement.prototype.showModal = function () {
      this.setAttribute('open', '');
    };
    HTMLDialogElement.prototype.close = function () {
      this.removeAttribute('open');
    };
  }
});

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
  delete document.documentElement.dataset.theme;
  await setLanguage('fr');
});

describe('UX-01: /profil single-column phone layout', () => {
  it('profile.css stacks sections to 1fr on <= 48em with full-width inputs, 44px touch targets and 84px bottom FAB clearance', () => {
    const css = readFileSync(join(process.cwd(), 'src/shell/profile.css'), 'utf8');
    expect(css).toContain('grid-template-columns: 1fr');
    expect(css).toContain('flex-direction: column');
    expect(css).toMatch(/\.mo-profile\s+\.mo-auth__input\s*\{[^}]*min-inline-size:\s*0/);
    expect(css).toMatch(/\.mo-profile\s+\.mo-auth__input\s*\{[^}]*max-inline-size:\s*100%/);
    expect(css).toMatch(/\.mo-profile\s+\.mo-auth__input\s*\{[^}]*box-sizing:\s*border-box/);
    expect(css).toMatch(/@media\s*\(width\s*<=\s*48em\)[\s\S]*padding-block-end:\s*5\.25rem/);
    expect(css).toMatch(/@media\s*\(width\s*<=\s*48em\)[\s\S]*min-block-size:\s*2\.75rem/);
  });

  it('renders all profile sections with responsive single-column classes in FR and AR', async () => {
    const ops = [
      fixture(accountGet, { email: 'owner@exemple.test', emailVerified: false, emailClaim: null, hasPassword: true }),
      fixture(ownerTransferGet, null),
    ];
    const routes = {
      'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Nadia Patron' } },
      'POST /v1/web/password/reset/available': { status: 200, body: { available: true } },
    };
    const transport = fixtureTransport(ops, routes);
    render(
      <SessionGate transport={transport} queryClient={createQueryClient()}>
        <ProfilePage />
      </SessionGate>,
    );
    expect(await screen.findByRole('heading', { name: 'Mon profil' })).toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: 'Confirmez votre e-mail' })).toBeInTheDocument();
    const root = document.querySelector('.mo-profile');
    expect(root).not.toBeNull();
    expect(root!.querySelector('.o-settings__boxes.mo-profile__boxes')).not.toBeNull();
    const sections = root!.querySelectorAll('section.o-settings__box.mo-profile__box');
    expect(sections.length).toBeGreaterThanOrEqual(3);

    cleanup();
    await setLanguage('ar');
    render(
      <SessionGate transport={fixtureTransport(ops, routes)} queryClient={createQueryClient()}>
        <ProfilePage />
      </SessionGate>,
    );
    expect(await screen.findByRole('heading', { name: 'ملفي الشخصي' })).toBeInTheDocument();
    expect(await screen.findByTestId('profile-email')).toBeInTheDocument();
    expect(document.querySelectorAll('.mo-profile section.o-settings__box.mo-profile__box').length).toBeGreaterThanOrEqual(3);
  });
});

describe('UX-09: Owner default = Accueil', () => {
  it('routes an authenticated Owner landing on / to /a/accueil/accueil while keeping /apps reachable', async () => {
    const { router, user } = renderShell('/', { perms: OWNER_PERMS, isOwner: true });
    await waitFor(() => expect(router.state.location.pathname).toBe('/a/accueil/accueil'));
    // Applications button still opens /apps directly
    await user.click(screen.getByRole('link', { name: /^Menu d'accueil/ }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/apps'));
    const grid = await screen.findByRole('region', { name: 'Applications' });
    expect(within(grid).getByRole('link', { name: 'Accueil' })).toBeInTheDocument();
  });

  it('keeps non-owners on their existing / landing (even with users.manage when isOwner is false)', async () => {
    const { router } = renderShell('/', { perms: OWNER_PERMS, isOwner: false });
    const grid = await screen.findByRole('region', { name: 'Applications' });
    expect(within(grid).getByRole('link', { name: 'Ventes' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/');
  });

  it('respects an Owner who explicitly opted out to the apps grid preference', async () => {
    writePref(`home.start`, 'apps');
    const { router } = renderShell('/', { perms: OWNER_PERMS, isOwner: true });
    const grid = await screen.findByRole('region', { name: 'Applications' });
    expect(within(grid).getByRole('link', { name: 'Ventes' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/');
  });
});

describe('UX-09: Phone navbar declutter (< 480px) & Profile menu utilities', () => {
  const activityFixtures: FixtureEntry[] = [
    fixture(activitiesMySummary, [{ recordType: 'quote', overdue: 1, today: 0, planned: 1 }]),
    fixture(activitiesMine, {
      rows: [
        {
          id: '00000000-0000-4000-8000-000000000701',
          recordType: 'quote',
          recordId: QUOTE_ID,
          recordLabel: 'DV-2026-0007',
          activityTypeId: TYPE_ID,
          typeKey: 'call',
          typeName: 'Appel',
          typeIcon: null,
          summary: 'Relancer',
          dueDate: '2026-11-10',
          dueState: 'overdue',
        },
      ],
      total: 1,
      groups: [],
      totals: null,
    } as never),
  ];

  it('phone (< 480px): hides Theme and Activités from top bar, puts both inside Profile menu (FR & AR), and sets dir="auto" on company name', async () => {
    const { router, user } = renderShell('/a/ventes/devis', {
      perms: ['sales.view'],
      isOwner: false,
      phone: true,
      extraOps: activityFixtures,
    });
    const header = (await screen.findByRole('banner')) as HTMLElement;
    // Company name carries dir="auto" so RTL does not clip the leading word of Latin company names
    const companyText = await within(header).findByText('Atelier Démo');
    const company = companyText.closest('.design-company');
    expect(company).not.toBeNull();
    expect(company).toHaveAttribute('dir', 'auto');
    expect(company).toHaveAttribute('title', 'Atelier Démo');
    // Theme toggle & Activités are NOT in the cramped phone top bar
    expect(header.querySelector('.design-appearance')).toBeNull();
    expect(within(header).queryByRole('button', { name: 'Activités' })).toBeNull();

    // Open phone Profile menu: Theme toggle + Activités (with badge) are inside
    await user.click(within(header).getByRole('button', { name: /^Menu utilisateur/ }));
    const menu = await screen.findByRole('menu');
    const themeBtn = within(menu).getByRole('menuitem', { name: 'Mode sombre' });
    expect(themeBtn).toBeInTheDocument();
    const actBtn = within(menu).getByRole('menuitem', { name: /Activités/ });
    expect(actBtn).toBeInTheDocument();
    await waitFor(() => expect(actBtn).toHaveTextContent('1'));

    // Toggle theme from Profile menu
    await user.click(themeBtn);
    expect(document.documentElement.dataset.theme).toBe('dark');

    // Reopen Profile menu: now offers Mode clair, and clicking Activités opens the activities dialog
    await user.click(within(header).getByRole('button', { name: /^Menu utilisateur/ }));
    const menu2 = await screen.findByRole('menu');
    expect(within(menu2).getByRole('menuitem', { name: 'Mode clair' })).toBeInTheDocument();
    await user.click(within(menu2).getByRole('menuitem', { name: /Activités/ }));
    const dialog = await screen.findByRole('dialog');
    const quoteLink = await within(dialog).findByRole('menuitem', { name: 'DV-2026-0007' });
    await user.click(quoteLink);
    await waitFor(() => expect(router.state.location.pathname).toBe(`/a/ventes/devis/${QUOTE_ID}`));

    // Arabic labels inside phone Profile menu
    await setLanguage('ar');
    await user.click(within(header).getByRole('button', { name: /^قائمة المستخدم/ }));
    const arMenu = await screen.findByRole('menu');
    expect(within(arMenu).getByRole('menuitem', { name: /الأنشطة/ })).toBeInTheDocument();
    expect(within(arMenu).getByRole('menuitem', { name: 'الوضع الفاتح' })).toBeInTheDocument();
  });

  it('desktop (>= 480px): keeps Theme toggle and Activités in top bar and does not duplicate them in Profile menu', async () => {
    const { user } = renderShell('/a/ventes/devis', {
      perms: ['sales.view'],
      isOwner: false,
      phone: false,
      extraOps: activityFixtures,
    });
    const header = (await screen.findByRole('banner')) as HTMLElement;
    expect(header.querySelector('.design-appearance')).not.toBeNull();
    expect(within(header).getByRole('button', { name: 'Activités' })).toBeInTheDocument();

    await user.click(within(header).getByRole('button', { name: /^Menu utilisateur/ }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).queryByRole('menuitem', { name: 'Mode sombre' })).toBeNull();
    expect(within(menu).queryByRole('menuitem', { name: 'Activités' })).toBeNull();
  });
});

describe('UX-09: Desktop sidebar active highlight & auto-scroll', () => {
  it('does not highlight Accueil (or any sidebar app) while on /apps', async () => {
    renderShell('/apps', { perms: OWNER_PERMS, isOwner: true, phone: false });
    await screen.findByRole('region', { name: 'Applications' });
    const rail = document.querySelector('.design-rail');
    expect(rail).not.toBeNull();
    expect(rail!.querySelector('[aria-current="page"]')).toBeNull();
  });

  it('scrolls the active sidebar app into view with block: "nearest" and wraps destinations for scroll cues', async () => {
    const scrollSpy = vi.fn();
    HTMLElement.prototype.scrollIntoView = scrollSpy;

    renderShell('/a/pointage/appel', { perms: OWNER_PERMS, isOwner: true, phone: false });
    await waitFor(() => {
      const active = document.querySelector('.design-rail .design-destinations a[aria-current="page"]');
      expect(active).not.toBeNull();
    });
    expect(document.querySelector('.design-destinations-wrap > .design-destinations')).not.toBeNull();
    expect(scrollSpy).toHaveBeenCalledWith({ block: 'nearest' });

    const shellCss = readFileSync(join(process.cwd(), 'src/shell/shell.css'), 'utf8');
    expect(shellCss).toContain('.design-destinations-wrap[data-scroll-more]::after');
    expect(shellCss).toMatch(/\.o-breadcrumbs__title\s*\{[^}]*text-overflow:\s*ellipsis/);
  });
});
