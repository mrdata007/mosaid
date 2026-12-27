// A refusal the person can correct is said with its reason on every screen (errorKey / ErrorState), in French and Arabic: never
// "Une erreur est survenue. Réessayez." alone. A failure nobody can correct keeps its sentence and its red square.
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { ApiFailure, type FailureCode } from '../../../api/errors';
import { i18n, setLanguage } from '../../../i18n';
import ar from '../../../i18n/ar/common.json';
import arViews from '../../../i18n/ar/views.json';
import fr from '../../../i18n/fr/common.json';
import frViews from '../../../i18n/fr/views.json';
import { errorKey, ErrorState } from '../states';

const REASONS: [FailureCode, RegExp, RegExp][] = [
  ['duplicate_partner', /a déjà cet ICE ou ce nom/, /بنفس التعريف الموحد للمقاولة \(ICE\)/],
  ['invalid_ice', /ICE.*15 chiffres/, /التعريف الموحد للمقاولة \(ICE\).*15 رقماً/],
  ['empty_document', /aucune ligne/, /أي سطر/],
  ['invalid_rate', /taux de TVA/, /نسب TVA/],
  ['invalid_quantity', /quantité/, /الكميات/],
  ['invalid_amount', /montant/, /المبالغ/],
  ['totals_mismatch', /total ne correspond pas/, /المجموع لا يطابق/],
  ['no_conversion', /unité que son produit n'a pas/, /وحدة غير مضافة إلى منتجه/],
  ['price_basis_changed', /HT ou TTC de la société a changé/, /احتساب الأثمان/],
  ['project_closed', /clôturé ou annulé/, /مغلق أو ملغى/],
  ['draft_changed', /Ce brouillon a changé/, /تغيّرت هذه المسودة/],
  ['value_changed', /ont changé entre-temps/, /تغيّرت البيانات/],
  ['already_decided', /déjà été traité/, /من قبل/],
  ['invalid_transition', /pas possible dans l'état actuel/, /غير ممكن في الحالة الحالية/],
  ['over_invoiced', /dépasse ce qui reste à facturer/, /يتجاوز ما تبقى للفوترة/],
  ['team_chat_off', /Messages est désactivé/, /الرسائل غير مفعّلة/],
  ['team_chat_person_gone', /ne fait plus partie de la société/, /لم يعد في الشركة/],
  ['bank_matched', /rapprochée d’une ligne de relevé bancaire/, /مع سطر في كشف البنك/],
];
const refusal = (code: FailureCode, status = 409) => new ApiFailure(status, code);
const shape = () => screen.getByRole('alert').querySelector('.o-state__shape')!.getAttribute('data-s');

afterEach(() => setLanguage('fr'));

describe('a refusal is said with its reason', () => {
  it.each(REASONS)('%s: French and Arabic, the "watch" triangle', async (code, french, arabic) => {
    render(<ErrorState error={refusal(code)} />);
    expect(screen.getByRole('alert')).toHaveTextContent(french);
    expect(screen.getByRole('alert')).not.toHaveTextContent(fr.errors.generic);
    expect(shape()).toBe('warn');
    cleanup();
    await setLanguage('ar');
    render(<ErrorState error={refusal(code)} />);
    expect(screen.getByRole('alert')).toHaveTextContent(arabic);
    expect(screen.getByRole('alert')).not.toHaveTextContent(ar.errors.generic);
  });

  it('every sentence of the catalogue is a refusal tested above, in both languages; the Arabic ones have Western digits', () => {
    const codes = REASONS.map(([code]) => code).sort();
    expect(Object.keys(frViews.refusals).sort()).toEqual(codes);
    expect(Object.keys(arViews.refusals).sort()).toEqual(codes);
    expect(Object.values(arViews.refusals).join(' ')).not.toMatch(/[٠-٩۰-۹]/);
  });

  it('before the screens and their catalogue are loaded, a refusal keeps the general sentence, never a raw key', () => {
    i18n.removeResourceBundle('fr', 'views');
    onTestFinished(() => void i18n.addResourceBundle('fr', 'views', frViews, true, true));
    expect(errorKey(refusal('empty_document', 400))).toBe('errors.generic');
    render(<ErrorState error={refusal('empty_document', 400)} />);
    expect(screen.getByRole('alert')).toHaveTextContent(fr.errors.generic);
    expect(shape()).toBe('danger');
  });

  it('busy (nothing was written) asks to wait, whatever its status', () => {
    expect(errorKey(refusal('busy', 409))).toBe('errors.busy');
  });

  it('no right, no connection, a server error and an unknown refusal keep their sentence and the red square', () => {
    expect(errorKey(refusal('forbidden_role', 403))).toBe('errors.forbidden');
    expect(errorKey(refusal('network', 0))).toBe('errors.network');
    expect(errorKey(refusal('internal', 500))).toBe('errors.server');
    expect(errorKey(refusal('unknown_code', 409))).toBe('errors.generic');
    expect(errorKey(new Error('empty_document'))).toBe('errors.generic');
    render(<ErrorState error={refusal('internal', 500)} />);
    expect(shape()).toBe('danger');
  });

  it("a screen's own sentence wins over the shared one", () => {
    render(<ErrorState error={refusal('empty_document', 400)} message="Ce devis n'a aucune ligne." />);
    expect(screen.getByRole('alert')).toHaveTextContent(/^Ce devis n'a aucune ligne\.$/);
  });
});

describe('ErrorState reveal', () => {
  it('brings the answer into view when it appears and at each new failure; without it nothing scrolls', () => {
    const shown: Element[] = [];
    Element.prototype.scrollIntoView = vi.fn(function (this: Element) { shown.push(this); });
    onTestFinished(() => void Reflect.deleteProperty(Element.prototype, 'scrollIntoView'));
    const first = refusal('empty_document', 400);
    const { rerender } = render(<ErrorState error={first} />);
    expect(shown).toHaveLength(0);
    rerender(<ErrorState error={first} reveal />);
    expect(shown).toEqual([screen.getByRole('alert')]);
    // drawn again for another reason (typing in the form): the page stays where the person is
    rerender(<ErrorState error={first} reveal />);
    expect(shown).toHaveLength(1);
    // the same refusal after a second click is a new answer
    rerender(<ErrorState error={refusal('empty_document', 400)} reveal />);
    expect(shown).toHaveLength(2);
  });
});

describe('the failures nobody can correct are told apart', () => {
  it.each([
    [new ApiFailure(0, 'network'), 'errors.network'],
    [new ApiFailure(429, 'rate_limited'), 'errors.busy'],
    [new ApiFailure(429, 'unknown_code'), 'errors.busy'],
    [new ApiFailure(403, 'forbidden_role'), 'errors.forbidden'],
    [new ApiFailure(404, 'not_found'), 'errors.notFound'],
    [new ApiFailure(500, 'unknown_code'), 'errors.server'],
    [new ApiFailure(502, 'unknown_code'), 'errors.server'],
  ] as const)('%o -> %s', (failure, key) => {
    expect(errorKey(failure)).toBe(key);
  });
});
