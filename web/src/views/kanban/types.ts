// A kanban screen is data (plan W-D2): the cards of an action, drawn from the rows of its list op. The
// search, sort and paging are the list definition's (one op, one search model for every view).
import type { OpDef } from '@erp/contract';
import type { ComponentType } from 'react';
import type { PermissionNeeds } from '../../apps/permissions';
import type { LabelKey } from '../../apps/registry';
import type { Status } from '../../mosaid/Shape';
import type { BadgeTone, ListViewDef, RowOf } from '../list/types';

export interface KanbanViewDef<T extends OpDef = OpDef> {
  list: ListViewDef<T>;
  /** Optional page styling, independent of the route and shell navigation. */
  className?: string;
  /** Partner directory. Its filters stay available when switching between cards and rows. */
  directory?: {
    filters: ComponentType;
    card: ComponentType<{ row: RowOf<T>; initials: string; onOpen: () => void }>;
  };
  /** Card line 1, start: the record's name (15.4 / 500). */
  title: (row: RowOf<T>) => string;
  /** Card line 1, end: an amount in centimes (14 / 700), from the server. */
  amount?: (row: RowOf<T>) => number | null;
  /** Permissions the amount needs on a product card (same as the list column's `needs`). */
  amountNeeds?: PermissionNeeds;
  /** Card line 2, muted (reference + date). */
  subtitle: (row: RowOf<T>) => string;
  /** A thin bar under the title: the server's progress in basis points (0..10000) and its words ("40 %"); null = no bar. */
  progress?: (row: RowOf<T>) => { bp: number; text: string; label: string } | null;
  /** Bottom end (product cards: under the lines): the status pill, or nothing. */
  badge?: (row: RowOf<T>) => { tone: BadgeTone; s?: Status; labelKey: LabelKey } | undefined;
  /** The activity clock of line 2: the row's activityState from the list op (none / overdue / today / planned). */
  activity?: (row: RowOf<T>) => string;
  /**
   * Partner cards (contacts.md K-01, ventes.md V-07): a drawn picture block flush left (a building or a
   * silhouette, never a photo), the subtitle as a 13 px line under the name (city), clock bottom end.
   */
  picture?: (row: RowOf<T>) => 'company' | 'person';
  /** G6: partner cards draw the initials of the name in the picture block instead of the grey drawn placeholder. */
  initials?: boolean;
  /** Partner cards: small counters at the bottom start (K-01: sales, invoices); an empty list draws nothing. */
  counters?: (row: RowOf<T>) => { id: string; icon: 'sales' | 'invoice'; labelKey: LabelKey; count: number; text?: string }[];
  /**
   * Product cards (ventes.md V-10): a 64 px image box at the start (the record's photo URL, or our drawn
   * placeholder when null), the name, `lines` under it (muted), the favourite star at the end (stub).
   */
  image?: (row: RowOf<T>) => string | null;
  lines?: (row: RowOf<T>) => string[];
  /** Product cards: keep the image box with our drawing when the record has no photo. */
  imagePlaceholder?: boolean;
  /** Optional action next to the standard card button, with its own keyboard target. */
  cardAction?: ComponentType<{ rec: RowOf<T> }>;
  /** A card opens this path instead of the record's form (e.g. W8: a project card opens its task board). */
  openPath?: (row: RowOf<T>) => string;
  /** Name of a group whose server label is a code (e.g. a status), else null = what its list calls the group (list/group-label.ts). */
  groupLabelKey?: (groupBy: string, key: string | null) => LabelKey | null;
  /**
   * GA-11: grouped, every column starts folded (its name and count only, a click opens it): grouping 300 customers
   * by city is ONE request (the groups) and no card, not one request and all the cards per city at once.
   */
  foldedGroups?: boolean;
  /** The empty state's guidance (same shape as the list's emptyHelp); without it the kanban says what its list says. */
  emptyHelp?: NonNullable<ListViewDef['emptyHelp']>;
  /**
   * A screen of its own instead of the cards (W10a: the tender board by stage on the shared drag board). It draws
   * its control panel itself (ViewControlPanel: the same search and view switcher).
   */
  board?: ComponentType;
}

export function defineKanban<T extends OpDef>(def: KanbanViewDef<T>): KanbanViewDef<T> {
  return def;
}
