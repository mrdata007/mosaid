import { checksPage, type OpInput, type OpOutput } from '@erp/contract';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMediaQuery } from '../../styles/useMediaQuery';
import { FilterIcon, SearchIcon } from '../../views/icons';
import { Dialog } from '../../views/dialog/Dialog';
import { DateInput } from '../../views/form/DateInput';
import '../../views/form/formbar.css';
import { AGE_FILTERS, KNOWN_SUBJECTS, personName, subjectOf } from './logic';

type Params = (key: string, value: string) => void;
type PageInput = OpInput<typeof checksPage>;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export function pageInput(p: URLSearchParams, history: boolean): PageInput {
  const age = p.get('age');
  const sort = p.get('sort');
  const decision = p.get('decision');
  const input: PageInput = {
    status: history ? 'decided' : 'waiting', sort: sort === 'asc' || sort === 'desc' ? sort : 'desc',
    offset: (pageNumber(p) - 1) * 50, limit: 50,
  };
  const type = p.get('type');
  if (type && type !== 'all') input.types = [type];
  if (p.get('q')?.trim()) input.search = p.get('q')!.trim().slice(0, 100);
  if (uuid.test(p.get('by') ?? '')) input.requestedBy = p.get('by')!;
  if (!history && (age === 'today' || age === 'over3' || age === 'over7')) input.age = age;
  if (history) {
    if (decision === 'approved' || decision === 'rejected') input.decision = decision;
    if (uuid.test(p.get('decidedBy') ?? '')) input.decidedBy = p.get('decidedBy')!;
    for (const key of ['from', 'to'] as const) {
      const value = p.get(key);
      if (value && checksPage.input.shape[key].safeParse(value).success) input[key] = value;
    }
  }
  return input;
}
export function pageNumber(p: URLSearchParams) {
  const n = Number(p.get('page'));
  return Number.isInteger(n) && n > 0 && n <= 42949673 ? n : 1;
}

export function QueueFilters({ params, facets, history, change }: {
  params: URLSearchParams; facets?: OpOutput<typeof checksPage>['facets']; history: boolean; change: Params;
}) {
  const { t } = useTranslation('verification');
  const phone = useMediaQuery('(width < 48em)');
  const [sheet, setSheet] = useState(false);
  const ids = useId();
  const val = (key: string, fallback = 'all') => params.get(key) || fallback;
  const people = history ? facets?.deciders : facets?.requesters;
  const who = history ? 'decidedBy' : 'by';
  const types = new Set<string>([...KNOWN_SUBJECTS, ...(facets?.types ?? []).map(x => x.type)]);
  const chosen = val('type');
  if (chosen !== 'all') types.add(chosen);
  // G2: the app's bar (label above, every box the button height, dates typed jj/mm/aaaa and sent ISO)
  const select = (key: string, label: string, items: { value: string; label: string }[], fallback?: string) =>
    <div className="o-field" data-size="list"><label className="o-field__label" htmlFor={`${ids}-${key}`}>{label}</label>
      <select id={`${ids}-${key}`} className="o-field__input" value={val(key, fallback)}
        onChange={e => change(key, e.target.value)}>{items.map(o => <option key={o.value} value={o.value} dir="auto">{o.label}</option>)}</select></div>;
  const filters = <div className="o-verif__filters o-formbar" role="group" aria-label={t('filters.label')}>
    {select('type', t('filters.type'), [{ value: 'all', label: t('filters.allTypes') }, ...[...types].map(type => ({ value: type, label: t(`subject.${subjectOf(type)}`) }))])}
    {/* On desktop the status strip already controls age or decision. */}
    {phone && !history && select('age', t('filters.age'), AGE_FILTERS.map(value => ({ value, label: t(`filters.ages.${value}`) })))}
    {select(who, t(history ? 'col.decidedBy' : 'filters.requester'), [
      { value: 'all', label: t('filters.allRequesters') },
      ...(people ?? []).map(p => ({ value: p.id, label: personName(p.name, t('deletedUser')) })),
      ...(val(who) !== 'all' && !people?.some(p => p.id === val(who)) ? [{ value: val(who), label: t('filters.selectedPerson') }] : []),
    ])}
    {phone && history && select('decision', t('col.status'), [{ value: 'all', label: t('filters.allDecisions') },
      ...(['approved','rejected'] as const).map(value => ({ value, label: t(`status.${value}`) }))])}
    {history && (['from','to'] as const).map(key => <div key={key} className="o-field" data-size="date">
      <label className="o-field__label" htmlFor={`${ids}-${key}`}>{t(`filters.${key}`)}</label>
      <DateInput id={`${ids}-${key}`} value={val(key, '') || null} formatHint stops="nothing" onChange={iso => change(key, iso ?? '')} /></div>)}
    {select('sort', t(history ? 'priorityDecision' : 'priorityDate'),
      (['asc','desc'] as const).map(value => ({ value, label: t(`filters.${value}`) })), 'desc')}
  </div>;
  return <div className="o-verif__tools o-formbar" data-history={history || undefined}>
    <div className="o-field o-verif__search" data-size="wide"><label className="o-field__label" htmlFor={`${ids}-q`}>{t('filters.quickSearch')}</label>
      <span className="o-verif__query"><SearchIcon /><input id={`${ids}-q`} type="search" title={t('filters.search')} className="o-field__input" maxLength={100} value={val('q','')} onChange={e => change('q', e.target.value)} /></span></div>
    {phone ? <><button type="button" className="o-btn o-btn--secondary" onClick={() => setSheet(true)}><FilterIcon />{t('filters.label')}</button>
      {sheet && <Dialog title={t('filters.label')} onClose={() => setSheet(false)} buttons={[
        { label: t('filters.show'), primary: true, onClick: () => setSheet(false) },
      ]}>{filters}</Dialog>}</> : filters}
  </div>;
}
