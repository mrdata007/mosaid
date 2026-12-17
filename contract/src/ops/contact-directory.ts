import { z } from 'zod';
import { defineOp } from '../op.js';
import { Id, IdAnswer, Ok } from './common.js';

const text = (max: number) => z.string().trim().min(1).max(max).regex(/^[^\u0000-\u001f\u007f\ud800-\udfff]*$/u);
const name = text(120);
const upper = (pattern: RegExp) => z.string().trim().regex(/^[a-zA-Z0-9-]+$/).toUpperCase().pipe(z.string().regex(pattern));
const unique = (max: number) => z.array(Id).max(max).refine((ids) => new Set(ids.map((id) => id.toLowerCase())).size === ids.length);
const revision = z.number().int().positive();

// A country group is derived from the partner's country. It is never a separate
// assignment on that partner. Banks are directory entries only, with no RIB.
export const ContactDetails = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('tag'), color: z.number().int().min(0).max(11) }),
  z.strictObject({ kind: z.literal('title'), abbreviation: text(30) }),
  z.strictObject({ kind: z.literal('industry'), fullName: text(240) }),
  z.strictObject({ kind: z.literal('country'), code: upper(/^[A-Z]{2}$/) }),
  z.strictObject({ kind: z.literal('region'), code: upper(/^[A-Z0-9][A-Z0-9-]{0,11}$/), countryId: Id }),
  z.strictObject({ kind: z.literal('country_group'), countryIds: unique(300) }),
  z.strictObject({ kind: z.literal('bank'), bic: upper(/^[A-Z]{6}[A-Z0-9]{2}([A-Z0-9]{3})?$/).nullable(), countryId: Id }),
]);

const entry = z.strictObject({ name, details: ContactDetails, active: z.boolean() });
export const ContactEntry = entry.extend({ id: Id, revision });
const version = z.union([
  z.strictObject({ id: z.null(), revision: z.null() }),
  z.strictObject({ id: Id, revision }),
]);

export const contactDirectoryList = defineOp({
  name: 'contact_directory.list',
  input: z.strictObject({}),
  output: z.array(ContactEntry),
});

export const contactDirectorySave = defineOp({
  name: 'contact_directory.save',
  input: z.strictObject({ clientEventId: Id, target: version, entry }),
  output: IdAnswer,
});

const partner = z.strictObject({ kind: z.enum(['customer', 'supplier']), id: Id });
export const ContactClassification = z.strictObject({
  tagIds: unique(50),
  titleId: Id.nullable(),
  industryId: Id.nullable(),
  countryId: Id.nullable(),
  regionId: Id.nullable(),
  bankId: Id.nullable(),
}).refine((row) => !row.regionId || !!row.countryId);

export const contactClassificationGet = defineOp({
  name: 'contact_classification.get',
  input: partner,
  output: z.strictObject({ revision: revision.nullable(), classification: ContactClassification }),
});

export const contactClassificationSave = defineOp({
  name: 'contact_classification.save',
  input: z.strictObject({ clientEventId: Id, partner, revision: revision.nullable(), classification: ContactClassification }),
  output: Ok,
});

export const CONTACT_DIRECTORY_OPS = [
  contactDirectoryList, contactDirectorySave, contactClassificationGet, contactClassificationSave,
] as const;
