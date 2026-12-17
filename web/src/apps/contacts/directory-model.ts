import type { contactDirectoryList, OpOutput } from '@erp/contract';
import type { LabelKey } from '../registry';

export type Entry = OpOutput<typeof contactDirectoryList>[number];
export type Details = Entry['details'];
export type Kind = Details['kind'];
export const routes = {
  tag: 'etiquettes',
  title: 'civilites',
  industry: 'secteurs',
  country: 'pays',
  region: 'etats',
  country_group: 'groupes-pays',
  bank: 'banques',
} as const satisfies Record<Kind, string>;
export const kinds = Object.keys(routes) as Kind[];
export const pathFor = (kind: Kind) => '/a/contacts/' + routes[kind];
export const directoryLabel = (kind: Kind) => `contacts:menu.${routes[kind]}` as LabelKey;
export const configKey = (key: string) => `contacts:config.${key}` as LabelKey;
export const nameKey = (kind: Kind) => configKey(kind === 'title' ? 'civilites.title' :
  (kind === 'country_group' ? 'groupesPays' : routes[kind]) + '.name');

export function initialDetails(kind: Kind): Details {
  switch (kind) {
    case 'tag': return { kind, color: 0 };
    case 'title': return { kind, abbreviation: '' };
    case 'industry': return { kind, fullName: '' };
    case 'country': return { kind, code: '' };
    case 'region': return { kind, countryId: '', code: '' };
    case 'country_group': return { kind, countryIds: [] };
    case 'bank': return { kind, countryId: '', bic: null };
  }
}

export function description(d: Details, names: ReadonlyMap<string, string>, colorName: (index: number) => string): string {
  switch (d.kind) {
    case 'tag': return colorName(d.color);
    case 'title': return d.abbreviation;
    case 'industry': return d.fullName;
    case 'country': return d.code;
    case 'region': return [d.code, names.get(d.countryId)].filter(Boolean).join(' · ');
    case 'country_group': return d.countryIds.map((id) => names.get(id)).filter(Boolean).join(' · ');
    case 'bank': return [d.bic, names.get(d.countryId)].filter(Boolean).join(' · ');
  }
}

/** An archived option stays readable on existing records without becoming assignable on another. */
export const optionsFor = (entries: Entry[], kind: Kind, current: readonly string[]) =>
  entries.filter((e) => e.details.kind === kind && (e.active || current.includes(e.id)));
export const toggleId = (ids: string[], id: string) => ids.includes(id) ? ids.filter((v) => v !== id) : [...ids, id];
