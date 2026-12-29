// 1635: contacts from Google and from the phone, sorted by hand into the CRM (docs/contact-sources.md). The list is the
// person's own: nobody else in the company sees it. Google itself (leave, come back, disconnect) goes through three routes
// (api/src/contacts/routes.ts), not ops: a key is involved.
import { z } from 'zod';
import { defineOp } from '../op.js';
import { Id, Ok } from './common.js';

const line = (max: number) => z.string().max(max);

/** One contact as the phone file or the phone's own picker gives it; the database cleans, cuts and de-duplicates. */
export const ContactRow = z.strictObject({
  name: line(300),
  company: line(300),
  phones: z.array(line(80)).max(20),
  emails: z.array(line(320)).max(20),
  city: line(200),
});
export type ContactRow = z.output<typeof ContactRow>;
/** A call carries at most this many contacts (and 64 KB). */
export const CONTACT_IMPORT_MAX = 200;
export const CONTACT_SORT_MAX = 100;

export const GoogleContactsState = z.strictObject({
  email: z.string(),
  /** Google no longer accepts the key: connect again. */
  broken: z.boolean(),
  /** The last look failed; tried again by itself. */
  failing: z.boolean(),
  syncing: z.boolean(),
  /** More contacts at Google than the list can hold: sort some, the rest comes at the next look. */
  listFull: z.boolean(),
  lastSyncAt: z.string().nullable(),
  hasContacts: z.boolean(),
  hasOther: z.boolean(),
});

export const contactSourcesStatus = defineOp({
  name: 'contact_sources.status',
  input: z.strictObject({}),
  output: z.strictObject({ googleAvailable: z.boolean(), google: GoogleContactsState.nullable() }),
});

export const ContactView = z.enum(['new', 'known', 'ignored']);
export const FoundContact = z.strictObject({
  id: Id,
  source: z.enum(['google', 'phone']),
  name: z.string(),
  companyName: z.string(),
  phone: z.string(),
  email: z.string(),
  city: z.string(),
  known: z.strictObject({ kind: z.enum(['customer', 'opportunity']), id: Id, name: z.string() }).nullable(),
});
export type FoundContact = z.output<typeof FoundContact>;

export const contactSourcesList = defineOp({
  name: 'contact_sources.list',
  input: z.strictObject({
    view: ContactView,
    search: z.string().trim().max(100).optional(),
    limit: z.number().int().min(1).max(100).default(50),
    offset: z.number().int().min(0).max(1_000_000).default(0),
  }),
  output: z.strictObject({
    counts: z.strictObject({ new: z.number().int(), known: z.number().int(), ignored: z.number().int() }),
    total: z.number().int(),
    rows: z.array(FoundContact),
  }),
});

export const contactSourcesImport = defineOp({
  name: 'contact_sources.import',
  input: z.strictObject({ rows: z.array(ContactRow).min(1).max(CONTACT_IMPORT_MAX) }),
  /** same: already in the list or sorted before; empty: neither phone nor e-mail; full: the list holds 10 000 already. */
  output: z.strictObject({ added: z.number().int(), same: z.number().int(), empty: z.number().int(), full: z.number().int() }),
});

export const contactSourcesEdit = defineOp({
  name: 'contact_sources.edit',
  input: z.strictObject({
    id: Id,
    name: z.string().trim().min(1).max(120),
    companyName: z.string().trim().max(120),
    phone: z.string().trim().max(40),
    email: z.string().trim().max(160),
    city: z.string().trim().max(80),
  }),
  output: Ok,
});

/** done | known (already in MOSAID: nothing created) | same_name (another client has this name) | invalid | gone (sorted meanwhile) */
export const ContactSortResult = z.enum(['done', 'known', 'same_name', 'invalid', 'gone']);
export const contactSourcesSort = defineOp({
  name: 'contact_sources.sort',
  input: z.strictObject({
    ids: z.array(Id).min(1).max(CONTACT_SORT_MAX),
    as: z.enum(['client', 'prospect', 'ignore', 'restore']),
  }),
  output: z.array(z.strictObject({ id: Id, result: ContactSortResult })),
});

export const contactSourcesRefresh = defineOp({ name: 'contact_sources.refresh', input: z.strictObject({}), output: Ok });

export const CONTACT_SOURCES_OPS = [
  contactSourcesStatus,
  contactSourcesList,
  contactSourcesImport,
  contactSourcesEdit,
  contactSourcesSort,
  contactSourcesRefresh,
] as const;

// ---- server only (api/src/contacts/routes.ts) ---------------------------------------------------------------
const Hash = z.string().regex(/^[0-9a-f]{64}$/);
const Sealed = z.string().min(20).max(4000);
export const contactSourcesConnectBegin = defineOp({
  name: 'contact_sources.connect_begin',
  input: z.strictObject({ stateHash: Hash, verifierSealed: Sealed }),
  output: Ok,
});
export const contactSourcesConnectTake = defineOp({
  name: 'contact_sources.connect_take',
  input: z.strictObject({ stateHash: Hash }),
  output: z.strictObject({ verifierSealed: Sealed, companyId: Id, userId: Id }),
});
const Revoke = z.strictObject({ revoke: Sealed.nullable(), companyId: Id, userId: Id });
export const contactSourcesConnectSave = defineOp({
  name: 'contact_sources.connect_save',
  input: z.strictObject({ email: z.string().min(3).max(254), tokenSealed: Sealed, hasContacts: z.boolean(), hasOther: z.boolean() }),
  output: Revoke,
});
export const contactSourcesDisconnect = defineOp({ name: 'contact_sources.disconnect', input: z.strictObject({}), output: Revoke });

// ---- the three routes, as the web app calls them -----------------------------------------------------------
/** The page of the web app Google sends the person back to. It must be declared word for word at Google. */
export const GOOGLE_RETURN_PATH = '/google/retour';
export const GoogleStartAnswer = z.strictObject({ redirectTo: z.string() });
export const GoogleFinishBody = z.strictObject({
  code: z.string().min(1).max(2000),
  state: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
});
