// Tags 1.2.0 (labelled live run of 2026-11-27, 97 public notices): the post-filters drop the false positives the
// independent judge confirmed (road drainage, studies / supervision, portal categories, street paving, framing-only)
// and keep the true tags; the offline replay of the RECORDED model outputs (no call, no cost) scores the trade tags
// against the final truth (gold + the judge's verdicts). It measures the code side only: the new prompt's number needs a
// paid re-run on the same notices.
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { loadNoticeTags } from '../../knowledge/src/notice-tags.js';
import { evaluateFolder } from '../src/cli/notice-reader-eval.js';
import { buildRequest, INPUT_MAX_TOKENS, requestTokens } from '../src/notice-reader/prompt.js';
import { postFilter } from '../src/notice-reader/post-filter.js';
import { finalTruth, score } from '../src/notice-reader/eval.js';
import { tagRules, type NoticeSource, type StoredItem } from '../src/notice-reader/quote-check.js';

const tags = loadNoticeTags(fileURLToPath(new URL('../../knowledge/', import.meta.url)));
const RULES = tagRules(tags);
const FIX = fileURLToPath(new URL('./fixtures/notice-reader-eval/', import.meta.url));
const it_ = (code: string, field: string, span: string, lotNo: number | null = null): StoredItem => ({ kind: 'trade', code, field, span, lotNo });
const codes = (src: NoticeSource, items: StoredItem[]) => postFilter(src, items, RULES).items.map((i) => i.code);

describe('post-filters (drops only)', () => {
  it('road drainage inside a road job is not eau_assainissement; a water object keeps it', () => {
    const road: NoticeSource = {
      notice: {
        object: 'Travaux de construction des routes non classées sur 28,5 km',
        qualification_text: "Equipement / B- Travaux routiers et voirie urbaine / B.3- Ouvrages d'assainissement routiers / Classe 2",
      },
    };
    expect(codes(road, [it_('voirie', 'object', 'construction des routes non classées'), it_('eau_assainissement', 'qualification_text', "Ouvrages d'assainissement routiers")])).toEqual(['voirie']);
    const water: NoticeSource = { notice: { object: "Travaux de voirie et d'assainissement liquide du quartier", activity_domains: 'Travaux / Travaux d’assainissement / Réseaux' } };
    expect(codes(water, [it_('eau_assainissement', 'activity_domains', 'Travaux d’assainissement')])).toEqual(['eau_assainissement']);
  });
  it('a study / assistance / supervision / control service keeps etudes_controle only', () => {
    const s: NoticeSource = { notice: { object: 'ASSISTANCE TECHNIQUE ET SUIVI DES TRAVAUX DE CONSTRUCTION DES ROUTES' } };
    expect(codes(s, [it_('voirie', 'object', 'CONSTRUCTION DES ROUTES'), it_('etudes_controle', 'object', 'SUIVI DES TRAVAUX')])).toEqual(['etudes_controle']);
    const works: NoticeSource = { notice: { object: 'Travaux de construction des routes et suivi topographique' } };
    expect(codes(works, [it_('voirie', 'object', 'construction des routes')])).toEqual(['voirie']);
  });
  it('a span from a portal CATEGORY (several trades) is dropped; the activity itself counts', () => {
    const s: NoticeSource = {
      notice: {
        object: 'Travaux de construction de l’espace de la mémoire',
        activity_domains: 'Travaux / Travaux d’étanchéité, isolation, plomberie et menuiserie / Travaux de plomberie sanitaire',
      },
    };
    expect(codes(s, [it_('menuiserie', 'activity_domains', 'plomberie et menuiserie'), it_('plomberie', 'activity_domains', 'Travaux de plomberie sanitaire')])).toEqual(['plomberie']);
    // a two-part entry: its last part IS the activity
    const two: NoticeSource = { notice: { object: 'Entretien des rues', activity_domains: 'Travaux / Travaux de voiries, chemins et pistes' } };
    expect(codes(two, [it_('voirie', 'activity_domains', 'Travaux de voiries, chemins et pistes')])).toEqual(['voirie']);
  });
  it('street paving is not gros_oeuvre; framing-only notices keep charpente_metallique only', () => {
    const paving: NoticeSource = { notice: { object: 'DALLAGES DES RUES : Dallages Des Rues En Béton' } };
    expect(codes(paving, [it_('gros_oeuvre', 'object', 'Dallages Des Rues En Béton')])).toEqual([]);
    const shelters: NoticeSource = {
      notice: { object: 'Travaux de construction de divers abris', activity_domains: 'Travaux / Travaux d’étanchéité, isolation, plomberie et menuiserie / Charpente en bois, métallique et Aluminium' },
    };
    expect(
      codes(shelters, [
        it_('gros_oeuvre', 'object', 'Travaux de construction de divers abris'),
        it_('charpente_metallique', 'activity_domains', 'Charpente en bois, métallique et Aluminium'),
      ]),
    ).toEqual(['charpente_metallique']);
  });
  it('requirements are never touched', () => {
    const s: NoticeSource = { notice: { object: 'Études techniques - visite des lieux obligatoire' } };
    const req: StoredItem = { kind: 'req', code: 'visite_obligatoire', field: 'object', span: 'visite des lieux obligatoire', lotNo: null };
    expect(postFilter(s, [req], RULES).items).toEqual([req]);
  });
});

describe('the closed list 1.2.0 and the prompt', () => {
  it('version 1.2.0 (open notices re-read within the caps); negative examples shown; still under 12 000 input tokens', () => {
    expect(tags.version).toBe('1.2.0');
    const b = buildRequest({ notice: { object: 'Travaux de voirie' } }, tags, 'claude-haiku-5-5');
    expect(b.request.cacheable).toMatch(/PAS : ouvrages d'assainissement ROUTIERS/);
    expect(b.request.cacheable).toMatch(/etudes_controle SEUL/);
    expect(requestTokens(b.request)).toBeLessThanOrEqual(INPUT_MAX_TOKENS);
  });
});

describe('offline replay of the 2026-11-27 labelled run (recorded outputs, no call)', () => {
  it('final truth = gold with the judge’s verdicts on the 28 disputes', () => {
    const t = finalTruth({ a: ['voirie', 'eau_assainissement'], b: [] }, [{ case: 1, notice_id: 'a', code: 'eau_assainissement' }, { case: 2, notice_id: 'b', code: 'etudes_controle' }], [
      { case: 1, applies: false },
      { case: 2, applies: true },
    ]);
    expect([...t.get('a')!]).toEqual(['voirie']);
    expect([...t.get('b')!]).toEqual(['etudes_controle']);
    expect(score(new Map([['a', new Set(['voirie', 'terrassement'])]]), t)).toMatchObject({ tp: 1, fp: 1, fn: 1 });
  });

  it('recorded outputs: 88,5 % precision without the post-filters (the live figure); at least 90 % with them, recall kept', () => {
    const r = evaluateFolder(FIX);
    expect(r.notices).toBe(97);
    expect(r.before).toMatchObject({ tp: 108, fp: 14, fn: 10 });
    expect(r.before.precision).toBeCloseTo(0.885, 3);
    expect(r.after.tp).toBe(r.before.tp); // no true tag lost
    expect(r.after.precision).toBeGreaterThanOrEqual(0.9);
    expect(r.after.recall).toBeCloseTo(r.before.recall, 6);
    console.log(`[eval] recorded outputs: precision ${(100 * r.before.precision).toFixed(1)} % -> ${(100 * r.after.precision).toFixed(1)} %, recall ${(100 * r.after.recall).toFixed(1)} %; dropped ${JSON.stringify(r.dropped.postFilter)}; still FP ${r.after.falsePositives.join(', ')}`);
  });
});
