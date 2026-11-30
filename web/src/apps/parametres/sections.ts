// Paramètres généraux: the sections of the page (sidebar on a computer, a list then one section on a phone).
// Pure rules (no React): which sections a person sees, which one is open, the deep link of each. The checks are
// the ones the page always had (users.manage, company.edit, the owner): only the navigation is new.

export const SETTINGS_SECTION_IDS = [
  'societe',
  'utilisateurs',
  'appareils',
  'roles',
  'metiers',
  'activites',
  'emails',
  'voix',
  'ia',
  'langue',
  'recuperation',
  'formule',
] as const;

export type SettingsSectionId = (typeof SETTINGS_SECTION_IDS)[number];

/** Who is looking: users.manage, company.edit, and the owner flag of me.company (undefined while it loads). */
export interface SettingsViewer {
  manage: boolean;
  companyEdit: boolean;
  owner: boolean | undefined;
}

const RULES: Record<SettingsSectionId, (v: SettingsViewer) => boolean> = {
  societe: () => true,
  utilisateurs: (v) => v.manage,
  appareils: (v) => v.manage,
  roles: (v) => v.manage,
  metiers: () => true,
  activites: (v) => v.companyEdit,
  emails: () => true,
  voix: () => true,
  ia: () => true,
  langue: () => true,
  recuperation: (v) => v.owner === true,
  formule: () => true,
};

/** The sections this person sees, in the sidebar order. */
export function visibleSections(v: SettingsViewer): SettingsSectionId[] {
  return SETTINGS_SECTION_IDS.filter((id) => RULES[id](v));
}

export const isSectionId = (s: string | null): s is SettingsSectionId => s !== null && (SETTINGS_SECTION_IDS as readonly string[]).includes(s);

/**
 * The section to draw for the `?section=` of the address:
 * - `open`: the section shown (a computer shows the first one when none is asked; a phone shows the list: null);
 * - `picked`: the address names a section the person sees (a phone then draws that section with its back link);
 * - `waiting`: the address names an owner-only section while me.company still loads (draw a loading state).
 */
export function pickSection(param: string | null, v: SettingsViewer, phone: boolean): { open: SettingsSectionId | null; picked: boolean; waiting: boolean } {
  const visible = visibleSections(v);
  if (isSectionId(param) && visible.includes(param)) return { open: param, picked: true, waiting: false };
  const waiting = isSectionId(param) && v.owner === undefined && param === 'recuperation';
  return { open: phone || waiting ? null : (visible[0] ?? null), picked: false, waiting };
}

/** The deep link of a section (or of the section list when no id). */
export const sectionHref = (id?: SettingsSectionId): string => (id ? `/a/parametres/general?section=${id}` : '/a/parametres/general');
