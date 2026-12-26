import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '../../i18n';
import { CreditMeter } from '../CreditMeter';
import { CreditChoices } from '../CreditChoices';
import CreditDialog from '../CreditDialog';
import { BillingPeriod, OfferAnchor } from '../PlanControls';
import { LockedFeature } from '../LockedFeature';

afterEach(async () => {
  vi.unstubAllEnvs();
  await setLanguage('fr');
});

describe('Mosaid IA credit meter', () => {
  it('shows the returned percentage without inferring the warning from the displayed counts', async () => {
    const user = userEvent.setup();
    const onNavigate = vi.fn();
    render(
      <MemoryRouter>
        <CreditMeter usedCredits={1240} totalCredits={2000} pctUsed={82} level="near" showPacks showUpgrades onNavigate={onNavigate} />
        <OfferAnchor id="recharges" className="o-offers__packs">Recharges</OfferAnchor>
        <OfferAnchor id="formules" className="o-offers__toolbar">Formules</OfferAnchor>
      </MemoryRouter>,
    );
    const meter = screen.getByRole('progressbar', { name: 'Crédits IA utilisés' });
    expect(meter).toHaveAttribute('aria-valuenow', '82');
    expect(document.querySelector('bdi[dir=ltr]')).toHaveTextContent('1 240 / 2 000');
    expect(screen.getByRole('status')).toHaveTextContent('Les recherches courantes restent disponibles');
    const packs = screen.getByRole('link', { name: 'Voir les recharges' });
    expect(packs).toHaveAttribute('href', '/abonnement#recharges');
    expect(screen.getByRole('link', { name: 'Changer de formule' })).toHaveAttribute('href', '/abonnement#formules');
    await user.click(packs);
    expect(onNavigate).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Recharges')).toHaveFocus();
    await user.click(screen.getByRole('link', { name: 'Changer de formule' }));
    expect(onNavigate).toHaveBeenCalledTimes(2);
    expect(screen.getByText('Formules')).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Masquer cet avertissement' }));
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
    expect(meter).toBeVisible();
  });

  it('Arabic keeps Western digits, hides unavailable upgrades, and announces exhaustion separately', async () => {
    await setLanguage('ar');
    const view = (exhausted: boolean) => (
      <MemoryRouter>
        <CreditMeter usedCredits={exhausted ? 11000 : 9900} totalCredits={11000} pctUsed={exhausted ? 100 : 90}
          level={exhausted ? 'exhausted' : 'near'} showPacks showUpgrades={false} />
      </MemoryRouter>
    );
    const { rerender, container } = render(view(false));
    expect(within(container).getAllByRole('link')).toHaveLength(1);
    expect(screen.getByRole('link', { name: 'عرض التعبئات' })).toHaveAttribute('href', '/abonnement#recharges');
    expect(screen.getByRole('progressbar', { name: 'رصيد Mosaid IA المستعمل' })).toHaveAttribute('aria-valuenow', '90');
    expect(container.querySelector('bdi[dir=ltr]')).toHaveTextContent('9 900 / 11 000');
    rerender(view(true));
    expect(screen.getByRole('status')).toHaveTextContent('نفد رصيد Mosaid IA');
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '100');
    expect(screen.queryByRole('button')).toBeNull();
    expect(container.textContent).not.toMatch(/[٠-٩۰-۹]/);
  });
});

describe('closed AI (no credits, or a spending limit)', () => {
  it('says why, without a full meter beside untouched credits', () => {
    const meter = (usedCredits: number, totalCredits: number) => (
      <MemoryRouter><CreditMeter usedCredits={usedCredits} totalCredits={totalCredits} pctUsed={100} level="exhausted" showPacks={false} showUpgrades={false} /></MemoryRouter>
    );
    const { rerender, container } = render(meter(0, 200));
    expect(screen.getByRole('status')).toHaveTextContent("n'est pas activée");
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(container.querySelector('bdi[dir=ltr]')).toHaveTextContent('0 / 200');
    rerender(meter(0, 0));
    expect(container.querySelector('bdi')).toBeNull();
    expect(screen.queryByRole('progressbar')).toBeNull();
  });
});

describe('credit choices', () => {
  it('keeps manual work available, labels each contact, and returns focus after Escape', async () => {
    vi.stubEnv('VITE_CONTACT_WHATSAPP', '000000000000');
    const user = userEvent.setup();
    const packs = [
      { id: 'pack_boost', name: 'Pack Boost', allowance: '+1 000 Crédits IA', price: '119 DH HT' },
      { id: 'pack_pro', name: 'Pack Pro', allowance: '+3 000 Crédits IA', price: '349 DH HT' },
      { id: 'pack_marches', name: 'Pack Marchés', allowance: '+8 000 Crédits IA', price: '899 DH HT' },
    ];
    function Host() {
      const [open, setOpen] = useState(false);
      return (
        <form>
          <button type="button" onClick={() => setOpen(true)}>Mosaid IA</button>
          {open && (
            <CreditDialog onClose={() => setOpen(false)}>
              <CreditChoices title="Recharges" items={packs} />
              <CreditChoices title="Changer de formule" items={[]} />
            </CreditDialog>
          )}
        </form>
      );
    }
    render(<Host />);
    const opener = screen.getByRole('button', { name: 'Mosaid IA' });
    await user.click(opener);
    const dialog = screen.getByRole('dialog', { name: 'Vos Crédits IA sont épuisés' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog.closest('form')).toBeNull();
    expect(dialog).toHaveTextContent(/factures.*UBL 2.1.*paie.*stock.*chèques/);
    expect(within(dialog).queryByRole('heading', { name: 'Changer de formule' })).toBeNull();
    const links = within(dialog).getAllByRole('link');
    expect(links).toHaveLength(3);
    expect(links[0]).toHaveFocus();
    for (const [i, pack] of packs.entries()) {
      expect(links[i]).toHaveAccessibleName('Contacter Mosaid pour ' + pack.name);
      expect(links[i]).toHaveAttribute('href', 'https://wa.me/000000000000');
      expect(links[i]).toHaveAttribute('rel', 'noopener noreferrer');
      expect(links[i]?.closest('li')).toHaveTextContent(pack.price);
    }
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(opener).toHaveFocus();
    await user.click(opener);
    await user.click(screen.getByRole('button', { name: 'Continuer dans Mosaid' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(opener).toHaveFocus();
  });

  it('explains premium features on focus, hover and tap without triggering a purchase or submit', async () => {
    const user = userEvent.setup();
    const submit = vi.fn();
    render(<form onSubmit={submit}><LockedFeature label="Analyse approfondie des PDF CPS et RC" /></form>);
    const button = screen.getByRole('button', { name: /PDF CPS et RC.*Fonction verrouillée/ });
    expect(screen.queryByRole('tooltip')).toBeNull();
    await user.tab();
    expect(button).toHaveFocus();
    expect(button).toHaveAccessibleDescription('Disponible avec Pro et Marchés.');
    expect(screen.getByRole('tooltip')).toBeVisible();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('tooltip')).toBeNull();
    expect(button).toHaveFocus();
    await user.tab();
    await user.hover(button);
    expect(screen.getByRole('tooltip')).toBeVisible();
    await user.unhover(button);
    expect(screen.queryByRole('tooltip')).toBeNull();
    await user.click(button);
    expect(screen.getByRole('tooltip')).toBeVisible();
    await user.click(button);
    expect(screen.queryByRole('tooltip')).toBeNull();
    expect(submit).not.toHaveBeenCalled();
  });

  it('offers six-month and yearly comparisons in Arabic with a keyboard, with no payment action', async () => {
    await setLanguage('ar');
    const change = vi.fn();
    const user = userEvent.setup();
    const { rerender } = render(<BillingPeriod period="monthly" onChange={change} freeMonths={2} />);
    const monthly = screen.getByRole('button', { name: 'شهري', pressed: true });
    const semiannual = screen.getByRole('button', { name: '6 أشهر', pressed: false });
    const annual = screen.getByRole('button', { name: /سنوي.*شهران مجانيان/, pressed: false });
    await user.tab();
    expect(monthly).toHaveFocus();
    await user.tab();
    expect(semiannual).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(change).toHaveBeenCalledExactlyOnceWith('semiannual');
    rerender(<BillingPeriod period="semiannual" onChange={change} freeMonths={2} />);
    expect(semiannual).toHaveAttribute('aria-pressed', 'true');
    expect(monthly).toHaveAttribute('aria-pressed', 'false');
    await user.tab();
    expect(annual).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(change).toHaveBeenCalledTimes(2);
    expect(change).toHaveBeenLastCalledWith('yearly');
    rerender(<BillingPeriod period="yearly" onChange={change} freeMonths={3} />);
    expect(annual).toHaveAccessibleName(/سنوي.*3 أشهر مجانية/);
    expect(semiannual).toHaveAttribute('aria-pressed', 'false');
    expect(annual).toHaveAttribute('aria-pressed', 'true');
    expect(monthly).toHaveAttribute('aria-pressed', 'false');
    await user.click(monthly);
    expect(change).toHaveBeenCalledTimes(3);
    expect(change).toHaveBeenLastCalledWith('monthly');
    expect(screen.queryByRole('link')).toBeNull();
  });
});
