import { mePermissions, planStatus, SupportContactAnswer } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { createQueryClient } from '../../api/query';
import { fixture, fixtureTransport, type RouteFixtures } from '../../api/transport';
import { companyServer, demoPlan, type DemoPlan } from '../../apps/fixtures';
import { SessionGate } from '../../auth/SessionGate';
import { setLanguage } from '../../i18n';
import { SESSION_PROOF_HEADER } from '../../onboarding/eligibility';
import { GUIDE_TEST_PROOF, guideServer } from '../../onboarding/fixtures';
import { appRoutes } from '../../router';
import { ShellConfigProvider } from '../../shell/context';
import { ErrorState } from '../../views/states/states';
import { DEFAULT_SUPPORT_CONTACT, mailtoHref, parseSupportContact, telHref, whatsappHref } from '../contact';

const FULL_SUPPORT = {
  email: 'aide@mosaid.ma',
  phone: '+212 5 22 00 00 00',
  whatsapp: '+212 6 00 00 00 00',
  hours: 'Lun–Ven 9h–18h',
};

function renderShell(
  path: string,
  {
    plan = demoPlan({ daysLeft: 10 }),
    routes = {},
    extraOps = [],
  }: {
    plan?: DemoPlan;
    routes?: RouteFixtures;
    extraOps?: ReturnType<typeof fixture>[];
  } = {},
) {
  const transport = fixtureTransport(
    [
      fixture(mePermissions, ['sales.view', 'users.manage']),
      fixture(planStatus, plan),
      ...companyServer({ permissions: ['sales.view', 'users.manage'], isOwner: plan.isOwner }),
      ...extraOps,
    ],
    {
      'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
      ...routes,
    },
  );
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider views={{}}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { transport, user: userEvent.setup() };
}

afterEach(async () => {
  localStorage.clear();
  await setLanguage('fr');
});

describe('public support response', () => {
  it('accepts the same public response shapes as the API contract', () => {
    const payloads: unknown[] = [
      DEFAULT_SUPPORT_CONTACT, FULL_SUPPORT, null, [], { email: 'aide@example.test' },
      { ...FULL_SUPPORT, email: null }, { ...FULL_SUPPORT, phone: 212 },
      { ...FULL_SUPPORT, whatsapp: false }, { ...FULL_SUPPORT, hours: [] }, { ...FULL_SUPPORT, extra: true },
    ];
    for (const payload of payloads) {
      expect(parseSupportContact(payload) !== null).toBe(SupportContactAnswer.safeParse(payload).success);
    }
  });

  it('trims configured values and falls back to the public email when it is blank', () => {
    expect(parseSupportContact({ email: ' ', phone: ' 123 ', whatsapp: ' ', hours: null })).toEqual({
      email: DEFAULT_SUPPORT_CONTACT.email, phone: '123', whatsapp: null, hours: null,
    });
  });
});

describe('support link helpers', () => {
  it('builds mailto, tel, and wa.me links and omits invalid/empty values', () => {
    expect(mailtoHref('contact@mosaid.ma')).toBe('mailto:contact@mosaid.ma');
    expect(mailtoHref('  ')).toBeNull();
    expect(telHref('+212 5 22 00 00 00')).toBe('tel:+212522000000');
    expect(telHref('---')).toBeNull();
    expect(whatsappHref('+212 6 00 00 00 00')).toBe('https://wa.me/212600000000');
    expect(whatsappHref('12345')).toBeNull();
    expect(whatsappHref(null)).toBeNull();
  });
});

describe('"Aide et contact" dialog in UserMenu', () => {
  it('shows only set values (email + onboarding offer) when optional fields are null', async () => {
    const { user } = renderShell('/');
    await user.click(await screen.findByRole('button', { name: 'Menu utilisateur' }));
    await user.click(screen.getByRole('menuitem', { name: 'Aide et contact' }));

    const dialog = await screen.findByRole('dialog', { name: 'Aide et contact' });
    const emailLink = within(dialog).getByRole('link', { name: 'contact@mosaid.ma' });
    expect(emailLink).toHaveAttribute('href', 'mailto:contact@mosaid.ma');
    expect(within(dialog).queryByText('Téléphone')).toBeNull();
    expect(within(dialog).queryByText('WhatsApp')).toBeNull();
    expect(within(dialog).queryByText('Horaires')).toBeNull();
    expect(within(dialog).getByText('Mise en route par notre équipe : 1 500 DH HT')).toBeInTheDocument();
    const pricing = within(dialog).getByRole('link', { name: 'Voir les tarifs' });
    expect(pricing).toHaveAttribute('href', 'https://mosaid.ma/tarifs.html');
    expect(pricing).toHaveAttribute('target', '_blank');
    expect(pricing).toHaveAttribute('rel', 'noopener noreferrer');

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('shows all configured fields (email, phone, WhatsApp, hours) with proper links and LTR bdi', async () => {
    const { user } = renderShell('/', {
      routes: { 'GET /v1/public/support': { status: 200, body: FULL_SUPPORT } },
    });
    await user.click(await screen.findByRole('button', { name: 'Menu utilisateur' }));
    await user.click(screen.getByRole('menuitem', { name: 'Aide et contact' }));

    const dialog = await screen.findByRole('dialog', { name: 'Aide et contact' });
    expect(within(dialog).getByRole('link', { name: 'aide@mosaid.ma' })).toHaveAttribute('href', 'mailto:aide@mosaid.ma');
    const phoneLink = within(dialog).getByRole('link', { name: '+212 5 22 00 00 00' });
    expect(phoneLink).toHaveAttribute('href', 'tel:+212522000000');
    expect(phoneLink.querySelector('bdi')).toHaveAttribute('dir', 'ltr');

    const waLink = within(dialog).getByRole('link', { name: '+212 6 00 00 00 00' });
    expect(waLink).toHaveAttribute('href', 'https://wa.me/212600000000');
    expect(waLink).toHaveAttribute('target', '_blank');
    expect(waLink).toHaveAttribute('rel', 'noopener noreferrer');
    expect(waLink.querySelector('bdi')).toHaveAttribute('dir', 'ltr');

    expect(within(dialog).getByText('Lun–Ven 9h–18h')).toBeInTheDocument();
  });

  it('renders Arabic RTL labels and LTR bdi around contact links', async () => {
    await setLanguage('ar');
    const { user } = renderShell('/', {
      routes: { 'GET /v1/public/support': { status: 200, body: FULL_SUPPORT } },
    });
    expect(document.documentElement).toHaveAttribute('dir', 'rtl');

    await user.click(await screen.findByRole('button', { name: 'قائمة المستخدم' }));
    await user.click(screen.getByRole('menuitem', { name: 'المساعدة والتواصل' }));

    const dialog = await screen.findByRole('dialog', { name: 'المساعدة والتواصل' });
    expect(within(dialog).getByText('الإعداد والتشغيل من طرف فريقنا: 1 500 درهم دون احتساب الضريبة')).toBeInTheDocument();
    expect(within(dialog).getByRole('link', { name: 'عرض الأسعار' })).toHaveAttribute('href', 'https://mosaid.ma/tarifs.html');
    const emailLink = within(dialog).getByRole('link', { name: 'aide@mosaid.ma' });
    expect(emailLink.querySelector('bdi')).toHaveAttribute('dir', 'ltr');
    const phoneLink = within(dialog).getByRole('link', { name: '+212 5 22 00 00 00' });
    expect(phoneLink.querySelector('bdi')).toHaveAttribute('dir', 'ltr');
  });
});

describe('"Besoin d\'aide ?" placement in all 5 screens', () => {
  it('1. visible on PIN LoginPage and shared FacePickerPage', async () => {
    const loginTransport = fixtureTransport([], {
      'GET /v1/web/session': { status: 200, body: { state: 'signed_out', displayName: 'Samir' } },
      'GET /v1/public/support': { status: 200, body: FULL_SUPPORT },
    });
    const first = render(
      <SessionGate transport={loginTransport} queryClient={createQueryClient()}>
        <span />
      </SessionGate>,
    );
    expect(await screen.findByRole('heading', { name: 'Connexion' })).toBeInTheDocument();
    expect(screen.getByText("Besoin d'aide ?")).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'aide@mosaid.ma' })).toHaveAttribute('href', 'mailto:aide@mosaid.ma');
    first.unmount();

    const faceTransport = fixtureTransport([], {
      'GET /v1/web/session': { status: 200, body: { state: 'shared', displayName: 'Tablette' } },
      'GET /v1/web/shared/faces': { status: 200, body: { faces: [] } },
      'GET /v1/public/support': { status: 200, body: FULL_SUPPORT },
    });
    render(
      <SessionGate transport={faceTransport} queryClient={createQueryClient()}>
        <span />
      </SessionGate>,
    );
    expect(await screen.findByRole('heading', { name: 'Qui êtes-vous ?' })).toBeInTheDocument();
    expect(screen.getByText("Besoin d'aide ?")).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'WhatsApp' })).toHaveAttribute('href', 'https://wa.me/212600000000');
  });

  it('2. visible on generic ErrorState (with default fallback outside SessionGate)', () => {
    render(<ErrorState error={new Error('boom')} />);
    const alert = screen.getByRole('alert');
    expect(within(alert).getByText("Besoin d'aide ?")).toBeInTheDocument();
    expect(within(alert).getByRole('link', { name: 'contact@mosaid.ma' })).toHaveAttribute('href', 'mailto:contact@mosaid.ma');
  });

  it('3. visible on trial-ending PlanStrip', async () => {
    renderShell('/', {
      plan: demoPlan({ daysLeft: 3 }),
      routes: { 'GET /v1/public/support': { status: 200, body: FULL_SUPPORT } },
    });
    await waitFor(() => expect(document.querySelector('.o-plan-strip')).not.toBeNull());
    const strip = document.querySelector('.o-plan-strip') as HTMLElement;
    expect(strip).toHaveAttribute('data-tone', 'trial');
    expect(within(strip).getByText("Besoin d'aide ?")).toBeInTheDocument();
    expect(within(strip).getByRole('link', { name: 'aide@mosaid.ma' })).toHaveAttribute('href', 'mailto:aide@mosaid.ma');
  });

  it('4. visible on read-only PlanStrip (owner only) and on blocked LockPage', async () => {
    const ownerTransport = fixtureTransport(
      [fixture(mePermissions, ['sales.view']), fixture(planStatus, demoPlan({ access: 'read_only', isOwner: true }))],
      { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } } },
    );
    const ownerView = render(
      <SessionGate transport={ownerTransport} queryClient={createQueryClient()}>
        <ShellConfigProvider views={{}}>
          <RouterProvider router={createMemoryRouter(appRoutes(), { initialEntries: ['/'] })} />
        </ShellConfigProvider>
      </SessionGate>,
    );
    await waitFor(() => expect(document.querySelector('.o-plan-strip')).not.toBeNull());
    const strip = document.querySelector('.o-plan-strip') as HTMLElement;
    expect(strip).toHaveAttribute('data-tone', 'read-only');
    expect(within(strip).getByText("Besoin d'aide ?")).toBeInTheDocument();
    expect(within(strip).getByRole('link', { name: 'contact@mosaid.ma' })).toBeInTheDocument();
    ownerView.unmount();

    // Staff can read the configured support address while the strip keeps its no-link contract.
    const otherView = render(
      <SessionGate
        transport={fixtureTransport(
          [fixture(mePermissions, ['sales.view']), fixture(planStatus, demoPlan({ access: 'read_only', isOwner: false }))],
          {
            'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
            'GET /v1/public/support': { status: 200, body: FULL_SUPPORT },
          },
        )}
        queryClient={createQueryClient()}
      >
        <ShellConfigProvider views={{}}>
          <RouterProvider router={createMemoryRouter(appRoutes(), { initialEntries: ['/'] })} />
        </ShellConfigProvider>
      </SessionGate>,
    );
    await waitFor(() => expect(document.querySelector('.o-plan-strip')).not.toBeNull());
    const nonOwnerStrip = document.querySelector('.o-plan-strip') as HTMLElement;
    expect(nonOwnerStrip).toHaveAttribute('data-tone', 'read-only');
    expect(within(nonOwnerStrip).getByText("Besoin d'aide ?")).toBeInTheDocument();
    expect(await within(nonOwnerStrip).findByText('aide@mosaid.ma')).toHaveAttribute('dir', 'ltr');
    expect(within(nonOwnerStrip).queryByRole('link')).toBeNull();
    otherView.unmount();

    // LockPage (blocked)
    renderShell('/', {
      plan: demoPlan({ access: 'blocked', isOwner: true }),
      routes: { 'GET /v1/public/support': { status: 200, body: FULL_SUPPORT } },
    });
    expect(await screen.findByRole('heading', { name: 'Votre essai est terminé. Vos données sont gardées.' })).toBeInTheDocument();
    const lockCard = document.querySelector('.o-plan-lock__card') as HTMLElement;
    expect(within(lockCard).getByText("Besoin d'aide ?")).toBeInTheDocument();
    expect(within(lockCard).getByRole('link', { name: 'aide@mosaid.ma' })).toHaveAttribute('href', 'mailto:aide@mosaid.ma');
  });

  it('5. visible only on the last step of "Premiers pas" (GuidePage)', async () => {
    await import('../../onboarding/GuidePage');
    renderShell('/premiers-pas', {
      extraOps: guideServer(),
      routes: {
        'GET /v1/web/session': {
          status: 200,
          body: { state: 'signed_in', displayName: 'Samir' },
          headers: new Headers({ [SESSION_PROOF_HEADER]: GUIDE_TEST_PROOF }),
        },
        'GET /v1/public/support': { status: 200, body: FULL_SUPPORT },
      },
    });
    expect(await screen.findByRole('heading', { name: 'Premiers pas' })).toBeInTheDocument();
    await waitFor(() => expect(document.querySelectorAll('.mo-onboarding__step').length).toBeGreaterThan(1));
    const steps = [...document.querySelectorAll('.mo-onboarding__step')];
    for (let i = 0; i < steps.length - 1; i++) {
      expect(within(steps[i] as HTMLElement).queryByText("Besoin d'aide ?")).toBeNull();
    }
    const last = steps[steps.length - 1] as HTMLElement;
    expect(within(last).getByText("Besoin d'aide ?")).toBeInTheDocument();
    expect(within(last).getByRole('link', { name: 'aide@mosaid.ma' })).toHaveAttribute('href', 'mailto:aide@mosaid.ma');
  });
});
