// Drive (0064): the contract side. Op names follow defineOp (one dot); the list query takes only its
// enums; inputs refuse extra keys and the documented limits.
import { describe, expect, it } from 'vitest';
import {
  ALL_OPS,
  DRIVE_FILE_MAX_BYTES,
  DRIVE_INLINE_MIMES,
  DRIVE_MIMES,
  DRIVE_OPS,
  driveDocumentsCreate,
  DriveDocumentsQuery,
  driveEventsList,
  driveFoldersRoles,
  driveFoldersSetAccess,
  FILE_KINDS,
  FileUploadAnswer,
  FileUploadQuery,
  PLAN_READ_OPS,
} from '../src/index.js';

describe('drive contract', () => {
  it('35 ops, all in ALL_OPS, none for the shop phone, step-up only on drive.set_retention (0101) and drive_documents.delete_permanently (0107)', () => {
    expect(DRIVE_OPS.length).toBe(35);
    const actions = DRIVE_OPS.map(o => o.name).filter(name => name.startsWith('drive_actions.'));
    expect(actions.sort()).toEqual(['drive_actions.list', 'drive_actions.run', 'drive_actions.save']);
    expect(PLAN_READ_OPS).toContain('drive_actions.list');
    expect(PLAN_READ_OPS).not.toContain('drive_actions.save');
    expect(PLAN_READ_OPS).not.toContain('drive_actions.run');
    expect(ALL_OPS).toContain(driveFoldersRoles);
    expect(PLAN_READ_OPS).toContain('drive_folders.roles');
    for (const o of DRIVE_OPS) {
      expect(ALL_OPS).toContain(o);
      expect([o.name, o.shop, o.stepUp]).toEqual([o.name, false, ['drive.set_retention', 'drive_documents.delete_permanently'].includes(o.name)]);
      expect(o.name).toMatch(/^(drive_folders|drive_documents|drive_versions|drive_tags|drive_events|drive_actions|drive)\.[a-z_]+$/);
    }
  });

  it('files: kind drive, 25 MB, the drive types; only images and PDF inline', () => {
    expect(FILE_KINDS).toContain('drive');
    expect(DRIVE_FILE_MAX_BYTES).toBe(26214400);
    expect(FileUploadQuery.safeParse({ id: '7d1b2c3e-0000-4000-8000-000000000001', kind: 'drive' }).success).toBe(true);
    for (const m of DRIVE_MIMES) expect(FileUploadAnswer.safeParse({ id: '7d1b2c3e-0000-4000-8000-000000000001', mime: m, bytes: 1 }).success, m).toBe(true);
    expect([...DRIVE_INLINE_MIMES].sort()).toEqual(['application/pdf', 'image/jpeg', 'image/png', 'image/webp']);
  });

  it('documents query: defaults, enums only, at most 20 tags', () => {
    expect(DriveDocumentsQuery.parse({})).toEqual({
      filters: [],
      groupBy: null,
      search: null,
      sort: { field: 'updated', dir: 'desc' },
      offset: 0,
      limit: 80,
      folderId: null,
      tagIds: [],
      linked: null,
      docType: null,
      anyVaultType: false,
      groupKey: null,
    });
    expect(DriveDocumentsQuery.parse({ docType: 'attestation_cnss', anyVaultType: true })).toMatchObject({ docType: 'attestation_cnss', anyVaultType: true });
    expect(DriveDocumentsQuery.safeParse({ docType: 'Not A Type' }).success).toBe(false);
    expect(DriveDocumentsQuery.safeParse({ filters: ['trashed', 'expiring'] }).success).toBe(true);
    expect(DriveDocumentsQuery.safeParse({ filters: ['deleted'] }).success).toBe(false);
    expect(DriveDocumentsQuery.safeParse({ sort: { field: 'size', dir: 'asc' } }).success).toBe(false);
    expect(DriveDocumentsQuery.safeParse({ tagIds: Array(21).fill('7d1b2c3e-0000-4000-8000-000000000001') }).success).toBe(false);
    expect(DriveDocumentsQuery.safeParse({ extra: 1 }).success).toBe(false);
  });

  it('writes: names trimmed and bounded, doc type lower snake case, rules read | write, events cursor digits only', () => {
    const base = { clientEventId: '7d1b2c3e-0000-4000-8000-000000000001', folderId: '7d1b2c3e-0000-4000-8000-000000000002', fileId: '7d1b2c3e-0000-4000-8000-000000000003' };
    expect(driveDocumentsCreate.input.parse({ ...base, name: '  Plan.pdf ' }).name).toBe('Plan.pdf');
    expect(driveDocumentsCreate.input.safeParse({ ...base, name: ' ' }).success).toBe(false);
    expect(driveDocumentsCreate.input.safeParse({ ...base, name: 'x'.repeat(201) }).success).toBe(false);
    expect(driveDocumentsCreate.input.safeParse({ ...base, name: 'x', docType: 'Attestation CNSS' }).success).toBe(false);
    expect(driveDocumentsCreate.input.safeParse({ ...base, name: 'x', docType: 'attestation_cnss', expiresOn: '2027-01-31' }).success).toBe(true);
    expect(driveDocumentsCreate.input.safeParse({ ...base, name: 'x', linked: { recordType: 'not_a_record_type', recordId: base.fileId } }).success).toBe(false);
    expect(driveFoldersSetAccess.input.safeParse({ folderId: base.folderId, rules: [{ roleId: base.fileId, level: 'admin' }] }).success).toBe(false);
    expect(driveEventsList.input.safeParse({ beforeSeq: '12; DROP' }).success).toBe(false);
    expect(driveEventsList.input.safeParse({ limit: 101 }).success).toBe(false);
  });
});
