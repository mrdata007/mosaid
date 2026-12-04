import { describe, expect, it } from 'vitest';
import {
  newestProgress, progressDir, publishRegister, readProgress, readTerminal, registerKey, retirementPath,
  terminalPath, verifySealSource,
  type Challenge, type RegisterStore,
} from '../src/cli/issue-register-transport.js';

const challenge: Challenge = {
  version: 1,
  lineage: '11111111-1111-1111-1111-111111111111',
  generation: '22222222-2222-2222-2222-222222222222',
  target: '33333333-3333-3333-3333-333333333333',
};
const company = '66666666-6666-6666-6666-666666666666';
const account = '77777777-7777-7777-7777-777777777777';
const entry = '88888888-8888-8888-8888-888888888888';
const otherId = '99999999-9999-9999-9999-999999999999';
const receipt = { company_id: company, doc_type: 'receipt', year: 2026, number: 12 };
const leaf = { company_id: company, bank_account_id: account, kind: 'cheque', series: 'A', first_number: '1', last_number: '20' };
const terminal = {
  version: 1, lineage: challenge.lineage, generation: challenge.generation, ancestors: [], revision: '12', terminal: true,
  target: challenge,
  series: {
    documents: [receipt],
    contracts: [{ company_id: company, family: 'service_orders', contract_id: otherId, number: 4 }],
    ledger: [{ company_id: company, journal: 'VT', fiscal_start: '2026-01-01', number: 1, entry_id: entry }],
    physical: [
      { ...leaf, number: '8', issued: true, reservation: null },
      { ...leaf, number: '9', issued: false, reservation: null },
      { ...leaf, number: '10', issued: false, reservation: otherId },
    ],
  },
};
const progress = { ...terminal, terminal: false, target: null };
const key = registerKey(Buffer.alloc(32, 11));
const path = terminalPath(challenge);
const retiredPath = retirementPath(terminal);

function fixture() {
  const objects = new Map<string, Buffer>();
  const store: RegisterStore = {
    async read(name) { return objects.get(name) ?? null; },
    async progressFiles(directory) {
      return newestProgress([...objects.keys()].filter(name => name.startsWith(directory + '/'))
        .map(name => name.slice(directory.length + 1)));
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
    await publishRegister(store, { ...progress, ...successor }, key);
    expect([...objects.keys()]).toContain(`issued-number-register/v1/${challenge.lineage}/${challenge.target}/progress/24.gcm`);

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
    const original = objects.get(`${progressDir(progress)}/12.gcm`);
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

  it('checks ledger identities, contract floors, and irreversible physical leaves and ranges', async () => {
    const { store } = await withProgress();
    const known = terminal.series;
    for (const series of [
      { ...known, ledger: [{ ...known.ledger[0]!, entry_id: otherId }] },
      { ...known, contracts: [{ ...known.contracts[0]!, number: 3 }] },
      { ...known, physical: known.physical.filter(row => row.number !== '9') },
      { ...known, physical: known.physical.map(row => ({ ...row, last_number: '21' })) },
    ]) {
      await expect(publishRegister(store, { ...terminal, revision: '91', series }, key)).rejects.toThrow('conflicts with authenticated');
    }
    const series = { ...known, physical: known.physical.filter(row => row.reservation === null) };
    const released = { ...terminal, revision: '92', series };
    await publishRegister(store, released, key);
    await expect(readTerminal(store, challenge, key)).resolves.toEqual(released);
  });

  it('covers earlier issued and lost leaves through the higher issued floor of the same book', async () => {
    const { store } = await withProgress();
    const advanced = { ...terminal, series: { ...terminal.series, physical: [{ ...leaf, number: '11', issued: true, reservation: null }] } };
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
    const mostRecent = `${progressDir(progress)}/19.gcm`;
    await publishRegister(newer.store, { ...progress, revision: '19', series: { ...progress.series, documents: [{ ...receipt, number: 19 }] } }, key);
    objects.set(mostRecent, newer.objects.get(mostRecent)!);
    await expect(readTerminal(store, challenge, key)).rejects.toThrow('conflicts with authenticated');
    objects.set(mostRecent, Buffer.alloc(12));
    await expect(readTerminal(store, challenge, key)).rejects.toThrow('Invalid encrypted');
    objects.delete(mostRecent);
    objects.delete(`${progressDir(progress)}/12.gcm`);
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
    expect(publishedPath).toContain('/progress/19.gcm');
    await expect(readProgress(store, publishedPath!, key)).resolves.toBe('19');
    expect(newestProgress(['9.gcm', '.pending', '19.gcm', '17.gcm'])).toEqual(['19.gcm', '17.gcm', '9.gcm']);
    await expect(readTerminal(store, challenge, key)).rejects.toThrow('unavailable');
  });
});
