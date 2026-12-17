// Boîte de réception (0115, slice S1): the eight inbox ops, their flags, and the shapes the web and
// the reader rely on (strict inputs, read fields nullable for a sender without the right).
import { describe, expect, it } from 'vitest';
import {
  ALL_OPS,
  FILE_KINDS,
  INBOX_OPS,
  InboxItem,
  InboxReading,
  inboxCreateDraft,
  inboxGet,
  inboxList,
  inboxReclassify,
  inboxUpload,
} from '../src/index.js';

const row = {
  id: '11111111-1111-4111-8111-111111111111',
  channel: 'upload',
  senderId: '22222222-2222-4222-8222-222222222222',
  senderName: 'Rachid',
  receivedAtLocal: '2026-11-19T09:15',
  note: null,
  class: null,
  status: 'received',
  checkReason: null,
  pages: 1,
  firstFileId: '33333333-3333-4333-8333-333333333333',
  duplicateOf: null,
  linkedType: null,
  linkedId: null,
  full: false,
  mine: true,
  partnerId: null,
  partnerName: null,
  matchBasis: null,
  readPartnerName: null,
  reference: null,
  totalCentimes: null,
};

describe('inbox ops', () => {
  it('are public; reads and upload are shop ops; office actions are not; none needs a PIN', () => {
    for (const o of INBOX_OPS) expect(ALL_OPS).toContain(o);
    expect(INBOX_OPS.map((o) => [o.name, o.shop, o.stepUp])).toEqual([
      ['inbox.list', true, false],
      ['inbox.counts', true, false],
      ['inbox.get', true, false],
      ['inbox.bill_arithmetic', false, false],
      ['inbox.upload', true, false],
      ['inbox.reclassify', false, false],
      ['inbox.create_draft', false, false],
      ['inbox.retry', false, false],
      ['inbox.reject', false, false],
      ['inbox.bin', true, false],
      ['inbox.restore', true, false],
      ['inbox.bin_list', true, false],
      ['inbox.accept_external', false, false],
      ['inbox.confirm_not_hr', false, false],
      ['inbox.release_from_rh', false, false],
      ['inbox_public.status', false, false],
      ['company.set_inbox_public', false, false],
      ['inbox_links.list', false, false],
      ['inbox_links.create', false, false],
      ['inbox_links.rotate', false, false],
      ['inbox_links.revoke', false, false],
    ]);
    expect(FILE_KINDS).toContain('inbox');
  });

  it('upload: 1-10 page ids, an event id, a note up to 2000; nothing else', () => {
    const ev = '44444444-4444-4444-8444-444444444444';
    expect(inboxUpload.input.safeParse({ clientEventId: ev, fileIds: [row.id] }).success).toBe(true);
    expect(inboxUpload.input.safeParse({ clientEventId: ev, fileIds: [] }).success).toBe(false);
    expect(inboxUpload.input.safeParse({ clientEventId: ev, fileIds: Array(11).fill(row.id) }).success).toBe(false);
    expect(inboxUpload.input.safeParse({ clientEventId: ev, fileIds: [row.id], note: 'x'.repeat(2001) }).success).toBe(false);
    expect(inboxUpload.input.safeParse({ clientEventId: ev, fileIds: [row.id], sender: row.senderId }).success).toBe(false);
    expect(inboxUpload.input.safeParse({ fileIds: [row.id] }).success).toBe(false);
  });

  it('list filters are closed enums; reclassify cannot set unreadable; create_draft takes an optional supplier', () => {
    expect(inboxList.input.parse({})).toEqual({ status: null, class: null, mine: false, external: null, offset: 0, limit: 80 });
    expect(inboxList.input.safeParse({ class: 'unread' }).success).toBe(true);
    expect(inboxList.input.safeParse({ class: 'x' }).success).toBe(false);
    expect(inboxList.input.safeParse({ limit: 201 }).success).toBe(false);
    expect(inboxReclassify.input.safeParse({ id: row.id, class: 'unreadable' }).success).toBe(false);
    expect(inboxReclassify.input.safeParse({ id: row.id, class: 'delivery_slip' }).success).toBe(true);
    expect(inboxCreateDraft.input.parse({ id: row.id })).toEqual({ id: row.id, supplierId: null });
    expect(inboxGet.input.safeParse({ id: 'nope' }).success).toBe(false);
  });

  it('an item for a sender without the right: read fields null; Casablanca minute text only', () => {
    const own = { ...row, files: [{ fileId: row.firstFileId, page: 1, mime: 'image/jpeg' }], decidedAtLocal: null, fields: null };
    expect(InboxItem.safeParse(own).success).toBe(true);
    expect(InboxItem.safeParse({ ...own, receivedAtLocal: '2026-11-19T09:15:00Z' }).success).toBe(false);
    expect(InboxItem.safeParse({ ...own, files: [{ fileId: row.id, page: 1, mime: 'text/plain' }] }).success).toBe(false);
  });

  it('a reading: strict, enum class, non-negative integer centimes, confidence 0..1', () => {
    expect(InboxReading.parse({ class: 'other' })).toEqual({ class: 'other', fields: {}, confidence: {}, lines: [] });
    expect(InboxReading.safeParse({ class: 'pay_now' }).success).toBe(false);
    expect(InboxReading.safeParse({ class: 'supplier_invoice', fields: { totalCentimes: -1 } }).success).toBe(false);
    expect(InboxReading.safeParse({ class: 'supplier_invoice', fields: { totalCentimes: 1.5 } }).success).toBe(false);
    expect(InboxReading.safeParse({ class: 'supplier_invoice', confidence: { totalCentimes: 2 } }).success).toBe(false);
    expect(InboxReading.safeParse({ class: 'supplier_invoice', action: 'pay' }).success).toBe(false);
  });
});
