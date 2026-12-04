import { createCipheriv } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  checkedCounters, countersTemplate, heartbeatDir, heartbeatFilename, newestProgress, progressDir, progressFilename,
  publishHeartbeat, publishRegister, qualifiesObservation, readProgress, readTerminal, recoveryActivity, recoveryProgress,
  registerKey, retirementPath,
  terminalPath, verifySealSource,
  type ActivityStore, type Challenge, type RegisterStore,
} from '../src/cli/issue-register-transport.js';

const challenge: Challenge = {
  version: 1,
  lineage: '11111111-1111-1111-1111-111111111111',
  generation: '22222222-2222-2222-2222-222222222222',
  target: '33333333-3333-3333-3333-333333333333',
};
const company = '66666666-6666-6666-6666-666666666666';
const account = '77777777-7777-7777-7777-777777777777';
const otherId = '99999999-9999-9999-9999-999999999999';
const receipt = { company_id: company, doc_type: 'receipt', year: 2026, number: 12 };
const leaf = { company_id: company, bank_account_id: account, kind: 'cheque', series: 'A', first_number: '1', last_number: '20' };
const terminal = {
  version: 2, lineage: challenge.lineage, generation: challenge.generation, ancestors: [], revision: '12', terminal: true,
  observedAt: '2026-12-04T13:52:00.000Z',
  target: challenge,
  series: {
    documents: [receipt],
    contracts: [{ company_id: company, family: 'service_orders', contract_id: otherId, number: 4 }],
    ledger: [{ company_id: company, journal: 'VT', fiscal_start: '2026-01-01', number: 4 }],
    physical: [{ ...leaf, number: '9' }],
  },
};
const progress = { ...terminal, terminal: false, target: null };
const key = registerKey(Buffer.alloc(32, 11));
const path = terminalPath(challenge);
const retiredPath = retirementPath(terminal);

function fixture() {
  const objects = new Map<string, Buffer>();
  const store: RegisterStore & ActivityStore = {
    async read(name) { return objects.get(name) ?? null; },
    async fileSize(name) { return objects.get(name)?.length ?? null; },
    async readHead(name, bytes) { return objects.get(name)?.subarray(0, bytes) ?? null; },
    async files(directory) {
      return [...objects.keys()].filter(name => name.startsWith(directory + '/'))
        .map(name => name.slice(directory.length + 1)).filter(name => !name.includes('/'));
    },
    async progressFiles(directory) {
      return newestProgress([...objects.keys()].filter(name => name.startsWith(directory + '/'))
        .map(name => name.slice(directory.length + 1)));
    },
    async generationNames(directory) {
      return [...new Set([...objects.keys()].filter(name => name.startsWith(directory + '/'))
        .map(name => name.slice(directory.length + 1).split('/')[0]!))];
    },
    async publish(name, contents) {
      // Model an immutable backend's same-size shortcut.
      if (objects.get(name)?.length === contents.length) return;
      objects.set(name, contents);
    },
  };
  return { store, objects };
}

async function withProgress() {
  const box = fixture();
  await publishRegister(box.store, progress, key);
  return box;
}

describe('off-site issued-number register', () => {
  it('keeps issued series encrypted and retries the same terminal without rewriting it', async () => {
    const { store, objects } = await withProgress();
    await publishRegister(store, terminal, key);
    const original = objects.get(path);
    const retired = objects.get(retiredPath);
    expect(original?.includes(Buffer.from('receipt'))).toBe(false);
    expect(await readTerminal(store, challenge, key)).toEqual(terminal);
    const { physical, ledger, contracts, documents } = terminal.series;
    await publishRegister(store, { ...terminal, series: { physical, ledger, contracts, documents } }, key);
    expect(objects.get(path)).toBe(original);
    expect(objects.get(retiredPath)).toBe(retired);
  });

  it('detects a same-size conflicting terminal instead of treating it as a successful retry', async () => {
    const { store, objects } = await withProgress();
    await publishRegister(store, terminal, key);
    const original = objects.get(path);
    const changed = { ...terminal, series: { ...terminal.series, documents: [{ ...receipt, number: 13 }] } };
    await expect(publishRegister(store, changed, key)).rejects.toThrow('conflicts');
    expect(objects.get(path)).toBe(original);
  });

  it('detects same-size changes made during publication before reporting success', async () => {
    const { store, objects } = await withProgress();
    const originalPublish = store.publish;
    store.publish = async (name, contents) => {
      if (name === path) objects.set(name, Buffer.alloc(contents.length, 10));
      else await originalPublish(name, contents);
    };
    await expect(publishRegister(store, terminal, key)).rejects.toThrow('differs on readback');
    await expect(readTerminal(store, challenge, key)).rejects.toThrow('Invalid encrypted');
  });

  it('cannot use progress, malformed content, a changed byte, another key or a truncated terminal', async () => {
    const { store, objects } = fixture();
    await publishRegister(store, progress, key);
    await expect(readTerminal(store, challenge, key)).rejects.toThrow('unavailable');
    const [copiedProgress] = objects.values();
    objects.set(path, copiedProgress!);
    await expect(readTerminal(store, challenge, key)).rejects.toThrow('authentication failed');
    objects.delete(path);

    await publishRegister(store, terminal, key);
    await expect(readTerminal(store, challenge, registerKey(Buffer.alloc(32, 22)))).rejects.toThrow('authentication failed');
    const valid = Buffer.from(objects.get(path)!);
    const changed = Buffer.from(valid);
    changed[changed.length - 1] = changed[changed.length - 1]! ^ 1;
    for (const invalid of [valid.subarray(0, -1), changed, Buffer.from(JSON.stringify(terminal))]) {
      objects.set(path, invalid);
      await expect(readTerminal(store, challenge, key)).rejects.toThrow();
    }
  });

  it('rejects copied evidence for a different target, writer generation or lineage', async () => {
    const { store, objects } = await withProgress();
    await publishRegister(store, terminal, key);
    const moved = '44444444-4444-4444-4444-444444444444';
    for (const other of [{ ...challenge, target: moved }, { ...challenge, generation: moved }, { ...challenge, lineage: moved }]) {
      expect(terminalPath(other)).not.toBe(path);
      await expect(readTerminal(store, other, key)).rejects.toThrow('unavailable');
      objects.set(terminalPath(other), objects.get(path)!);
      await expect(readTerminal(store, other, key)).rejects.toThrow('authentication failed');
    }
  });

  it('uses a fresh challenge from the original archive on two consecutive cutovers', async () => {
    const { store, objects } = await withProgress();
    await publishRegister(store, terminal, key);
    expect(await readTerminal(store, challenge, key)).toEqual(terminal);

    const secondChallenge = { ...challenge, target: '44444444-4444-4444-4444-444444444444' };
    const secondPath = terminalPath(secondChallenge);
    const successor = {
      generation: challenge.target, ancestors: [challenge.generation], revision: '24',
      series: { ...terminal.series, documents: [{ ...receipt, number: 24 }] },
    };
    const secondTerminal = { ...terminal, ...successor, target: secondChallenge };
    const successorProgress = { ...progress, ...successor };
    await publishRegister(store, successorProgress, key);
    expect([...objects.keys()]).toContain(`${progressDir(successorProgress)}/${progressFilename(successorProgress)}`);

    await expect(readTerminal(store, secondChallenge, key)).rejects.toThrow('unavailable');
    objects.set(secondPath, objects.get(path)!);
    await expect(readTerminal(store, secondChallenge, key)).rejects.toThrow('authentication failed');
    objects.delete(secondPath);

    await publishRegister(store, secondTerminal, key);
    expect(await readTerminal(store, secondChallenge, key)).toEqual(secondTerminal);
    expect(await readTerminal(store, challenge, key)).toEqual(terminal);
  });

  it('rejects reduced receipt evidence at a newer revision and leaves the newest progress intact', async () => {
    const { store, objects } = await withProgress();
    const original = objects.get(`${progressDir(progress)}/${progressFilename(progress)}`);
    const series = { ...terminal.series, documents: [{ ...receipt, number: 7 }] };
    await expect(publishRegister(store, { ...progress, revision: '90', series }, key)).rejects.toThrow('conflicts with authenticated');
    await expect(verifySealSource(store, { ...progress, revision: '90', series }, challenge, key)).rejects.toThrow('conflicts with authenticated');
    await expect(publishRegister(store, { ...terminal, revision: '91', series }, key)).rejects.toThrow('conflicts with authenticated');
    expect([...objects.values()]).toEqual([original]);
  });

  it.each(['sales_invoice', 'sales_credit_note'])('allows changes to a provisional %s start until a real number is issued', async type => {
    const { store } = fixture();
    const issued = { ...receipt, doc_type: type, number: 12 };
    const provisional = { ...issued, number: 99, provisional: true };
    const publish = (revision: string, documents: Record<string, unknown>[]) =>
      publishRegister(store, { ...progress, revision, series: { ...progress.series, documents } }, key);

    await publish('13', [provisional]);
    await publish('14', [{ ...provisional, number: 50 }]);
    await publish('15', []);
    await publish('16', [provisional]);
    await publish('17', [issued]);
    await expect(publish('18', [provisional])).rejects.toThrow('conflicts with authenticated');
    await expect(publish('18', [])).rejects.toThrow('conflicts with authenticated');
    await expect(publish('18', [{ ...issued, number: 11 }])).rejects.toThrow('conflicts with authenticated');
    await expect(publishRegister(store, {
      ...terminal, revision: '19', series: { ...terminal.series, documents: [provisional] },
    }, key)).rejects.toThrow('conflicts with authenticated');
    const finalTerminal = { ...terminal, revision: '19', series: { ...terminal.series, documents: [issued] } };
    await publishRegister(store, finalTerminal, key);
    await expect(readTerminal(store, challenge, key)).resolves.toEqual(finalTerminal);
  });

  it('rejects provisional markers outside unissued invoice and credit-note counters', async () => {
    const { store, objects } = fixture();
    for (const row of [
      { ...receipt, provisional: true },
      { ...receipt, doc_type: 'sales_invoice', provisional: false },
      { ...receipt, doc_type: 'sales_credit_note', provisional: null },
    ]) {
      await expect(publishRegister(store, { ...progress, series: { ...progress.series, documents: [row] } }, key))
        .rejects.toThrow('Invalid issued-number register series');
    }
    expect(objects.size).toBe(0);
  });

  it('allows only a retired test identity to disappear and preserves the authenticated retirement', async () => {
    const { store } = fixture();
    const retiredCopy = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
    const activeCopy = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
    const active = { ...progress.series, documents: [...progress.series.documents, { ...receipt, company_id: activeCopy }] };
    const disposable = {
      documents: { ...receipt, company_id: retiredCopy },
      contracts: { ...progress.series.contracts[0]!, company_id: retiredCopy },
      ledger: { ...progress.series.ledger[0]!, company_id: retiredCopy },
      physical: { ...progress.series.physical[0]!, company_id: retiredCopy },
    };
    const before = {
      documents: [...active.documents, disposable.documents],
      contracts: [...active.contracts, disposable.contracts],
      ledger: [...active.ledger, disposable.ledger],
      physical: [...active.physical, disposable.physical],
    };
    const publish = (revision: string, series: Record<string, unknown>) => publishRegister(store, { ...progress, revision, series }, key);
    await publish('13', before);
    await expect(publish('14', active)).rejects.toThrow('conflicts with authenticated');
    const after = { ...active, retiredTestCompanies: [retiredCopy] };
    await expect(publish('14', { ...after, documents: [receipt] })).rejects.toThrow('conflicts with authenticated');
    await expect(publish('14', { ...after, documents: [{ ...receipt, company_id: activeCopy }] })).rejects.toThrow('conflicts with authenticated');
    await publish('14', after);

    await expect(publish('15', active)).rejects.toThrow('conflicts with authenticated');
    for (const family of ['documents', 'contracts', 'ledger', 'physical'] as const) {
      await expect(publish('15', { ...after, [family]: [...after[family], disposable[family]] })).rejects.toThrow('Invalid issued-number register series');
    }
    const sealed = { ...terminal, revision: '16', series: after };
    await publishRegister(store, sealed, key);
    await expect(readTerminal(store, challenge, key)).resolves.toEqual(sealed);
  });

  it('requires unique canonical retirement IDs and accepts an omitted or empty retirement list', async () => {
    const { store } = await withProgress();
    const publish = (retiredTestCompanies: unknown) => publishRegister(store, {
      ...progress, revision: '13', series: { ...progress.series, retiredTestCompanies },
    }, key);
    const retiredCopy = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
    for (const invalid of [null, retiredCopy, [retiredCopy, retiredCopy], [retiredCopy.toUpperCase()]]) {
      await expect(publish(invalid)).rejects.toThrow('Invalid issued-number register series');
    }
    await publish([]);
  });

  it('checks ledger and contract floors, and the scope and range of physical books', async () => {
    const { store } = await withProgress();
    const known = terminal.series;
    for (const series of [
      { ...known, ledger: [{ ...known.ledger[0]!, number: 3 }] },
      { ...known, ledger: [{ ...known.ledger[0]!, journal: 'OD' }] },
      { ...known, contracts: [{ ...known.contracts[0]!, number: 3 }] },
      { ...known, physical: [{ ...leaf, number: '8' }] },
      { ...known, physical: known.physical.map(row => ({ ...row, last_number: '21' })) },
    ]) {
      await expect(publishRegister(store, { ...terminal, revision: '91', series }, key)).rejects.toThrow('conflicts with authenticated');
    }
  });

  it('covers earlier issued and lost leaves through the higher issued floor of the same book', async () => {
    const { store } = await withProgress();
    const advanced = { ...terminal, series: { ...terminal.series, physical: [{ ...leaf, number: '11' }] } };
    await publishRegister(store, advanced, key);
    await expect(readTerminal(store, challenge, key)).resolves.toEqual(advanced);
  });

  it('requires the newest progress to be available and verifies it again on resume', async () => {
    const { store, objects } = fixture();
    await expect(publishRegister(store, terminal, key)).rejects.toThrow(/progress .*unavailable/);
    await publishRegister(store, progress, key);
    await publishRegister(store, terminal, key);

    // Model later evidence being discovered on the box after a stale terminal was published.
    const newer = fixture();
    const mostRecent = `${progressDir(progress)}/${progressFilename({ ...progress, revision: '19' })}`;
    await publishRegister(newer.store, { ...progress, revision: '19', series: { ...progress.series, documents: [{ ...receipt, number: 19 }] } }, key);
    objects.set(mostRecent, newer.objects.get(mostRecent)!);
    await expect(readTerminal(store, challenge, key)).rejects.toThrow('conflicts with authenticated');
    objects.set(mostRecent, Buffer.alloc(12));
    await expect(readTerminal(store, challenge, key)).rejects.toThrow('Invalid encrypted');
    objects.delete(mostRecent);
    objects.delete(`${progressDir(progress)}/${progressFilename(progress)}`);
    await expect(readTerminal(store, challenge, key)).rejects.toThrow(/progress .*unavailable/);
  });

  it('binds a retired writer to one successor and requires that authenticated record on resume', async () => {
    const { store, objects } = await withProgress();
    await publishRegister(store, terminal, key);
    const newTarget = { ...challenge, target: otherId };
    await expect(verifySealSource(store, progress, newTarget, key)).rejects.toThrow('already retired');
    await expect(publishRegister(store, { ...progress, revision: '19' }, key)).rejects.toThrow('already retired');
    await expect(publishRegister(store, { ...terminal, revision: '19', target: newTarget }, key)).rejects.toThrow('retirement conflicts');
    expect(objects.has(terminalPath(newTarget))).toBe(false);

    const intact = objects.get(retiredPath)!;
    objects.delete(retiredPath);
    await expect(readTerminal(store, challenge, key)).rejects.toThrow('retirement is unavailable');
    objects.set(retiredPath, intact.subarray(0, -1));
    await expect(readTerminal(store, challenge, key)).rejects.toThrow('authentication failed');
    const unrelated = await withProgress();
    await publishRegister(unrelated.store, { ...terminal, target: newTarget }, key);
    objects.set(retiredPath, unrelated.objects.get(retiredPath)!);
    await expect(readTerminal(store, challenge, key)).rejects.toThrow('retirement does not match');
    objects.set(retiredPath, intact);
    await publishRegister(store, terminal, key);
    await expect(readTerminal(store, challenge, key)).resolves.toEqual(terminal);
  });

  it('rejects unrelated archives, invalid ancestry and challenge IDs already used as generations', async () => {
    const { store, objects } = fixture();
    const successor = { ...terminal, generation: challenge.target, ancestors: [challenge.generation] };
    const unrelated = '44444444-4444-4444-4444-444444444444';
    const fresh = '55555555-5555-5555-5555-555555555555';
    const target = { ...challenge, target: fresh };
    for (const invalid of [
      { ...successor, target: { ...target, generation: unrelated } },
      { ...successor, target: { ...target, lineage: unrelated } },
      { ...successor, target: { ...target, target: successor.generation } },
      { ...successor, target: { ...target, generation: successor.generation, target: challenge.generation } },
      { ...successor, target, ancestors: [challenge.generation, challenge.generation] },
      { ...successor, target, ancestors: [challenge.generation, successor.generation] },
      { ...successor, target, ancestors: [challenge.generation, 'invalid UUID'] },
    ]) {
      await expect(publishRegister(store, invalid, key)).rejects.toThrow('Invalid issued-number register');
    }
    expect(objects.size).toBe(0);
  });

  it('catches up from the complete database series once the box returns', async () => {
    const { store, objects } = fixture();
    const onlinePublish = store.publish;
    store.publish = async () => { throw new Error('offline'); };
    await expect(publishRegister(store, progress, key)).rejects.toThrow('offline');
    expect(objects.size).toBe(0);
    store.publish = onlinePublish;
    const afterOutage = { ...progress, revision: '19', series: { ...progress.series, documents: [{ ...receipt, number: 19 }] } };
    await publishRegister(store, afterOutage, key);
    const [publishedPath] = objects.keys();
    expect(publishedPath).toBe(`${progressDir(progress)}/${progressFilename(afterOutage)}`);
    await expect(readProgress(store, publishedPath!, key)).resolves.toBe('19');
    const filenames = ['9', '19', '17'].map(revision => progressFilename({ ...progress, revision }));
    expect(newestProgress([...filenames, '.pending'])).toEqual([filenames[1], filenames[2], filenames[0]]);
    await expect(readTerminal(store, challenge, key)).rejects.toThrow('unavailable');
  });

  it('refreshes the authenticated observation even when the source revision is unchanged', async () => {
    const { store, objects } = await withProgress();
    const dumpAt = '2026-12-04T13:54:00.000Z';
    const original = `${progressDir(progress)}/${progressFilename(progress)}`;
    const oldBytes = objects.get(original);
    await expect(recoveryProgress(store, challenge, key, dumpAt)).resolves.toMatchObject({
      lastKnown: { revision: '12', observedAt: progress.observedAt }, usable: false,
    });
    const refreshed = { ...progress, observedAt: '2026-12-04T13:55:00.000Z' };
    await publishRegister(store, refreshed, key);
    await expect(recoveryProgress(store, challenge, key, dumpAt)).resolves.toMatchObject({
      lastKnown: { revision: '12', observedAt: refreshed.observedAt }, usable: true,
    });
    expect(objects.get(original)).toBe(oldBytes);
    const latest = `${progressDir(progress)}/${progressFilename(refreshed)}`;
    objects.set(latest, oldBytes!);
    await expect(recoveryProgress(store, challenge, key, dumpAt)).resolves.toMatchObject({
      lastKnown: { revision: '12', observedAt: progress.observedAt }, usable: false,
    });
  });

  it('keeps a readable floor when the newest object is corrupted or listed but missing', async () => {
    const { store, objects } = await withProgress();
    const refreshed = { ...progress, observedAt: '2026-12-04T13:55:00.000Z' };
    const latest = `${progressDir(progress)}/${progressFilename(refreshed)}`;
    await publishRegister(store, refreshed, key);
    objects.set(latest, Buffer.alloc(20));
    const dumpAt = '2026-12-04T13:51:00.000Z';
    await expect(recoveryProgress(store, challenge, key, dumpAt)).resolves.toMatchObject({ lastKnown: progress, usable: false });
    const read = store.read;
    store.read = name => name === latest ? Promise.resolve(null) : read(name);
    await expect(recoveryProgress(store, challenge, key, dumpAt)).resolves.toMatchObject({ lastKnown: progress, usable: false });
    store.generationNames = async () => { throw new Error('lineage listing offline'); };
    await expect(recoveryProgress(store, challenge, key, dumpAt)).resolves.toMatchObject({ lastKnown: progress, usable: false });
    await expect(recoveryProgress(fixture().store, challenge, key, dumpAt)).resolves.toEqual({ lastKnown: null, usable: false });
  });

  it('finds authenticated successor floors from an ancestor archive without a terminal for the new challenge', async () => {
    const { store } = await withProgress();
    await publishRegister(store, terminal, key);
    const oldArchive = { ...challenge, target: otherId };
    const successor = {
      ...progress, generation: challenge.target, ancestors: [challenge.generation], observedAt: '2026-12-04T14:05:00.000Z',
      series: { ...progress.series, documents: [{ ...receipt, number: 28 }] },
    };
    await publishRegister(store, successor, key);
    await expect(readTerminal(store, oldArchive, key)).rejects.toThrow('unavailable');
    await expect(recoveryProgress(store, oldArchive, key, '2026-12-04T13:55:00.000Z')).resolves.toMatchObject({
      lastKnown: { generation: challenge.target, series: { documents: [{ ...receipt, number: 28 }] } }, usable: true,
    });
  });

  it('preserves a trusted ancestor floor when the archive generation itself has no readable observations', async () => {
    const { store } = await withProgress();
    const selected = { ...challenge, generation: challenge.target, target: otherId };
    const result = await recoveryProgress(store, selected, key, '2026-12-04T13:50:00.000Z', [challenge.generation]);
    expect(result).toMatchObject({ usable: false, lastKnown: {
      lineage: selected.lineage, generation: selected.generation, ancestors: [challenge.generation], series: progress.series,
    } });
    await expect(recoveryProgress(store, selected, key, '2026-12-04T13:50:00.000Z', []))
      .resolves.toEqual({ lastKnown: null, usable: false });
  });

  it('requires both lead checks, the exact challenge, and counters at least as high as every known required scope', async () => {
    const { store } = await withProgress();
    const known = (await recoveryProgress(store, challenge, key, '2026-12-04T14:00:00.000Z')).lastKnown;
    const good = {
      version: 2, target: challenge, checkedIssuedDocuments: true, checkedPhysicalBooks: true,
      series: { ...progress.series, documents: [{ ...receipt, number: 18 }] },
    };
    expect(checkedCounters(good, challenge, known, true)).toEqual(good);
    expect(() => checkedCounters({ ...good, checkedPhysicalBooks: false }, challenge, known, true)).toThrow('attest both');
    expect(() => checkedCounters({ ...good, target: { ...challenge, target: otherId } }, challenge, known, true)).toThrow('match this restore challenge');
    expect(() => checkedCounters({ ...good, series: { ...good.series, ledger: [] } }, challenge, known, true))
      .toThrow('Counters file omits a required issued-number scope.');
    expect(() => checkedCounters({
      ...good, series: { ...good.series, documents: [], ledger: [{ ...good.series.ledger[0]!, number: 3 }] },
    }, challenge, known, true)).toThrow('Counters file lowers a known issued-number floor.');
    expect(checkedCounters({ ...good, series: { ...good.series, ledger: [] } }, challenge, known, false)).toBeDefined();
    expect(checkedCounters(good, challenge, null, true)).toEqual(good);
  });

  it('keeps authenticated v1 progress as an older lower bound without granting freshness', async () => {
    const { store, objects } = fixture();
    const { observedAt, ...base } = progress;
    const old = {
      ...base, version: 1, series: {
        ...progress.series,
        ledger: [
          { ...progress.series.ledger[0]!, number: 3, entry_id: account },
          { ...progress.series.ledger[0]!, number: 9, entry_id: otherId },
        ],
        physical: [
          { ...leaf, number: '8', issued: true, reservation: null },
          { ...leaf, number: '10', issued: false, reservation: null },
          { ...leaf, number: '12', issued: false, reservation: otherId },
        ],
      },
    };
    const oldPath = `${progressDir(progress)}/${old.revision}.gcm`;
    const nonce = Buffer.alloc(12, 9);
    const cipher = createCipheriv('aes-256-gcm', key, nonce);
    cipher.setAAD(Buffer.from('mosaid-issued-number-register-v1:' + oldPath));
    const body = Buffer.concat([cipher.update(JSON.stringify(old)), cipher.final()]);
    objects.set(oldPath, Buffer.concat([Buffer.from('MSIREG1\0'), nonce, body, cipher.getAuthTag()]));
    const result = await recoveryProgress(store, challenge, key, observedAt);
    expect(result).toMatchObject({ usable: false, lastKnown: { series: {
      ledger: [{ ...progress.series.ledger[0]!, number: 9 }], physical: [{ ...leaf, number: '10' }],
    } } });
    expect(() => checkedCounters({
      version: 2, target: challenge, checkedIssuedDocuments: true, checkedPhysicalBooks: true, series: progress.series,
    }, challenge, result.lastKnown, true)).toThrow('lowers a known');
  });

  it('produces an unsigned local counters template for actual issued scopes only', () => {
    const template = countersTemplate(challenge, {
      ...terminal.series,
      documents: [...terminal.series.documents, { ...receipt, doc_type: 'sales_invoice', provisional: true }],
      retiredTestCompanies: [otherId],
    });
    expect(template).toEqual({ version: 2, target: challenge, checkedIssuedDocuments: false, checkedPhysicalBooks: false, series: terminal.series });
    expect(() => checkedCounters(template, challenge, null, true)).toThrow('attest both');
  });

  it('rejects a register after the dump when independent source activity shows a multi-hour gap', async () => {
    const { store } = await withProgress();
    const dumpAt = '2026-12-04T13:50:00.000Z';
    const heartbeat = { version: 1, lineage: challenge.lineage, generation: challenge.generation,
      ancestors: [], observedAt: '2026-12-04T17:52:00.000Z' };
    await publishHeartbeat(store, heartbeat, key);
    const activity = await recoveryActivity(store, dumpAt, { target: challenge, ancestors: [], key });
    expect(activity).toEqual({ lastAlive: heartbeat.observedAt, certain: true });
    await expect(recoveryProgress(store, challenge, key, dumpAt, [], activity.lastAlive)).resolves.toMatchObject({
      lastKnown: { observedAt: progress.observedAt }, usable: false,
    });
    expect(qualifiesObservation(progress.observedAt, dumpAt, '2026-12-04T14:07:00.000Z')).toBe(true);
    expect(qualifiesObservation(progress.observedAt, dumpAt, '2026-12-04T14:07:00.001Z')).toBe(false);
  });

  it('takes both legacy and paired dump names and the actual Drive manifest creation time', async () => {
    const { store, objects } = fixture();
    const dumpAt = '2026-12-04T13:50:00.000Z';
    const pairName = 'mosaid-20261204T154200Z.dump.age';
    objects.set('db/mosaid-20261204T154100Z.dump.age', Buffer.from('archive'));
    objects.set('db/paired/' + pairName, Buffer.from('archive'));
    objects.set('db/paired/mosaid-20261304T165900Z.dump.age', Buffer.from('invalid date'));
    await expect(recoveryActivity(store, dumpAt)).resolves.toEqual({ lastAlive: '2026-12-04T15:42:00.000Z', certain: true });
    objects.set(`db/paired/${pairName}.manifest.json`, Buffer.from(JSON.stringify({ version: 1, databaseDump: pairName,
      createdAt: '2026-12-04T15:58:00.000Z', keys: [], files: [] })));
    await expect(recoveryActivity(store, dumpAt)).resolves.toEqual({ lastAlive: '2026-12-04T15:58:00.000Z', certain: true });
    objects.set('drive/manifest.json', Buffer.from(JSON.stringify({ version: 1,
      createdAt: '2026-12-04T16:35:00.000Z', keys: [], files: [] })));
    await expect(recoveryActivity(store, dumpAt)).resolves.toEqual({ lastAlive: '2026-12-04T16:35:00.000Z', certain: true });
  });

  it('reads only the canonical source header of a large Drive manifest and verifies its dated association', async () => {
    const { store, objects } = fixture();
    const dumpAt = '2026-12-04T13:50:00.000Z';
    const createdAt = '2026-12-04T17:42:00.000Z';
    const name = 'mosaid-20261204T154200Z.dump.age';
    const path = `db/paired/${name}.manifest.json`;
    objects.set(path, Buffer.alloc(1)); // List the object, without allocating its archive-sized contents.
    const fileSize = store.fileSize;
    store.fileSize = requested => requested === path ? Promise.resolve(100 * 1024 * 1024) : fileSize(requested);
    const read = store.read;
    store.read = requested => requested === path ? Promise.reject(new Error('Unexpected full read')) : read(requested);
    let pairedName = name;
    store.readHead = async (requested, limit) => {
      expect(requested).toBe(path);
      expect(limit).toBeLessThan(10_000);
      const head = Buffer.alloc(limit, 0x20);
      head.write(`{\n "version": 1,\n "createdAt": "${createdAt}",\n "masterKeyId": "backup-key-1",\n "databaseDump": "${pairedName}",\n "keys": [\n`);
      return head;
    };
    await expect(recoveryActivity(store, dumpAt)).resolves.toEqual({ lastAlive: createdAt, certain: true });
    pairedName = 'mosaid-20261204T154300Z.dump.age';
    await expect(recoveryActivity(store, dumpAt)).resolves.toEqual({ lastAlive: dumpAt, certain: false });
    store.readHead = async (_requested, limit) => Buffer.alloc(limit, 0x20);
    await expect(recoveryActivity(store, dumpAt)).resolves.toEqual({ lastAlive: dumpAt, certain: false });
  });

  it('preserves valid last-alive evidence but signals uncertainty for corrupt or unreachable newer evidence', async () => {
    const { store, objects } = fixture();
    const dumpAt = '2026-12-04T13:50:00.000Z';
    const identity = { target: challenge, ancestors: [], key };
    const beat = { version: 1, lineage: challenge.lineage, generation: challenge.generation,
      ancestors: [], observedAt: '2026-12-04T14:10:00.000Z' };
    await publishHeartbeat(store, beat, key);
    const firstPath = `${heartbeatDir(beat)}/${heartbeatFilename(beat)}`;
    const first = objects.get(firstPath)!;
    await publishHeartbeat(store, beat, key);
    expect(objects.get(firstPath)).toBe(first);
    const falseFresh = { ...beat, observedAt: '2026-12-04T15:10:00.000Z' };
    objects.set(`${heartbeatDir(beat)}/${heartbeatFilename(falseFresh)}`, first);
    objects.set('drive/manifest.json', Buffer.from('bad manifest'));
    const files = store.files;
    store.files = directory => directory === 'db/paired' ? Promise.reject(new Error('provider unavailable')) : files(directory);
    await expect(recoveryActivity(store, dumpAt, identity)).resolves.toEqual({ lastAlive: beat.observedAt, certain: false });
  });
});
