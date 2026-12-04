import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';

const MAGIC = Buffer.from('MSIREG1\0');
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const REVISION = /^(0|[1-9][0-9]{0,18})$/;
const LEGACY_OBSERVATION = '1970-01-01T00:00:00.000Z';
export const MAX_REGISTER_BYTES = 64 * 1024 * 1024;

export type Challenge = { version: 1; lineage: string; generation: string; target: string };
type RegisterBase = {
  version: 2;
  lineage: string;
  generation: string;
  ancestors: string[];
  revision: string;
  observedAt: string;
  series: Record<string, unknown>;
};
type Progress = RegisterBase & { terminal: false; target: null };
type Terminal = RegisterBase & { terminal: true; target: Challenge };
type Register = Progress | Terminal;
const FAMILIES = ['documents', 'contracts', 'ledger', 'physical'] as const;

export class RegisterError extends Error {}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function uuid(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}

export function utcTimestamp(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(+date) && date.toISOString() === value;
}

export function challenge(value: unknown): Challenge {
  if (!object(value) || value.version !== 1 || Object.keys(value).length !== 4
      || !uuid(value.lineage) || !uuid(value.generation) || !uuid(value.target) || value.target === value.generation) {
    throw new RegisterError('Invalid restore challenge.');
  }
  return { version: 1, lineage: value.lineage, generation: value.generation, target: value.target };
}

export function register(value: unknown): Register {
  if (!object(value) || value.version !== 2 || Object.keys(value).length !== 9
      || !uuid(value.lineage) || !uuid(value.generation)
      || !Array.isArray(value.ancestors) || !value.ancestors.every(uuid)
      || typeof value.revision !== 'string' || !REVISION.test(value.revision) || !utcTimestamp(value.observedAt)
      || !object(value.series)) {
    throw new RegisterError('Invalid issued-number register.');
  }
  const generations = new Set([...value.ancestors, value.generation]);
  if (generations.size !== value.ancestors.length + 1) throw new RegisterError('Invalid issued-number register ancestry.');
  const base = {
    version: 2 as const, lineage: value.lineage, generation: value.generation,
    ancestors: value.ancestors, revision: value.revision, observedAt: value.observedAt, series: value.series,
  };
  if (value.terminal === false && value.target === null) return { ...base, terminal: false, target: null };
  if (value.terminal === true) {
    const target = challenge(value.target);
    if (base.lineage === target.lineage && generations.has(target.generation) && !generations.has(target.target)) {
      return { ...base, terminal: true, target };
    }
  }
  throw new RegisterError('Invalid issued-number register.');
}

export function registerKey(master: Buffer): Buffer {
  return Buffer.from(hkdfSync('sha256', master, 'mosaid-issued-number-register', 'v1-aes-256-gcm', 32));
}

function generationPath(ref: Pick<Challenge, 'lineage' | 'generation'>): string {
  return `${lineagePath(ref.lineage)}/${ref.generation}`;
}

export function lineagePath(lineage: string): string {
  return `issued-number-register/v1/${lineage}`;
}

export function terminalPath(target: Challenge): string {
  // The restore can locate this object from its archive identity and new challenge,
  // even when the authoritative writer has advanced to a successor generation.
  return `${generationPath(target)}/terminal/${target.target}.gcm`;
}

export function progressDir(ref: Pick<Challenge, 'lineage' | 'generation'>): string {
  return `${generationPath(ref)}/progress`;
}

export function retirementPath(ref: Pick<Challenge, 'lineage' | 'generation'>): string {
  return `${generationPath(ref)}/retired.gcm`;
}

export function progressFilename(record: Pick<Register, 'observedAt' | 'revision'>): string {
  return `${Date.parse(record.observedAt)}-${record.revision}.gcm`;
}

function registerPath(record: Register): string {
  return record.terminal ? terminalPath(record.target) : `${progressDir(record)}/${progressFilename(record)}`;
}

export function requireTerminal(value: unknown, target: Challenge): Terminal {
  const record = register(value);
  if (!record.terminal || terminalPath(record.target) !== terminalPath(target)) {
    throw new RegisterError('Terminal does not match this restore challenge.');
  }
  return record;
}

function json(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(json).join(',') + ']';
  if (object(value)) return '{' + Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${json(value[key])}`).join(',') + '}';
  return JSON.stringify(value);
}

function invalidEvidence(): never {
  throw new RegisterError('Invalid issued-number register series.');
}

function rows(series: Register['series'], name: string): Record<string, unknown>[] {
  const data = series[name];
  if (!Array.isArray(data) || !data.every(object)) invalidEvidence();
  return data;
}

function text(value: unknown): string {
  if (typeof value !== 'string') invalidEvidence();
  return value;
}

function integer(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) invalidEvidence();
  return value;
}

function decimal(value: unknown): bigint {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]*)$/.test(value)) invalidEvidence();
  return BigInt(value);
}

function id(value: unknown): string {
  if (!uuid(value)) invalidEvidence();
  return value;
}

function addEvidence<T>(index: Map<string, T>, scope: (string | number)[], value: T) {
  const key = JSON.stringify(scope);
  if (index.has(key)) invalidEvidence();
  index.set(key, value);
}

type Floor = { company: string; number: bigint; provisional: boolean; row: Record<string, unknown> };

function indexEvidence(series: Register['series'], leadCounters = false) {
  if (Object.keys(series).some(name => !FAMILIES.some(family => family === name) && name !== 'retiredTestCompanies')) invalidEvidence();
  const retiredIds = Object.hasOwn(series, 'retiredTestCompanies') ? series.retiredTestCompanies : [];
  if ((leadCounters && Object.hasOwn(series, 'retiredTestCompanies')) || !Array.isArray(retiredIds) || !retiredIds.every(uuid)) invalidEvidence();
  const retired = new Set(retiredIds);
  if (retired.size !== retiredIds.length) invalidEvidence();

  const activeCompany = (value: unknown): string => {
    const company = id(value);
    if (retired.has(company)) invalidEvidence();
    return company;
  };
  const documents = new Map<string, Floor>();
  const contracts = new Map<string, Floor>();
  const ledger = new Map<string, Floor>();
  const physical = new Map<string, Floor>();
  for (const row of rows(series, 'documents')) {
    const company = activeCompany(row.company_id);
    const type = text(row.doc_type);
    const provisional = Object.hasOwn(row, 'provisional');
    if (Object.keys(row).length !== (provisional ? 5 : 4) || (provisional
        && (leadCounters || row.provisional !== true || (type !== 'sales_invoice' && type !== 'sales_credit_note')))) {
      invalidEvidence();
    }
    addEvidence(documents, [company, type, integer(row.year)], { company, number: BigInt(integer(row.number)), provisional, row });
  }
  for (const row of rows(series, 'contracts')) {
    const company = activeCompany(row.company_id);
    if (Object.keys(row).length !== 4) invalidEvidence();
    addEvidence(contracts, [company, text(row.family), id(row.contract_id)], { company, number: BigInt(integer(row.number)), provisional: false, row });
  }
  for (const row of rows(series, 'ledger')) {
    const company = activeCompany(row.company_id);
    if (Object.keys(row).length !== 4) invalidEvidence();
    addEvidence(ledger, [company, text(row.journal), text(row.fiscal_start)], { company, number: BigInt(integer(row.number)), provisional: false, row });
  }
  for (const row of rows(series, 'physical')) {
    const company = activeCompany(row.company_id);
    const number = decimal(row.number);
    const first = decimal(row.first_number);
    const last = decimal(row.last_number);
    if (Object.keys(row).length !== 7 || first > number || last < number) invalidEvidence();
    addEvidence(physical, [company, id(row.bank_account_id), text(row.kind), text(row.series), first.toString(), last.toString()],
      { company, number, provisional: false, row });
  }
  return { retired, documents, contracts, ledger, physical };
}

function requireCoverage(candidate: Register, observed: Progress | null) {
  const current = indexEvidence(candidate.series);
  if (!observed) return;
  if (json(candidate.ancestors) !== json(observed.ancestors)) {
    throw new RegisterError('Source history conflicts with authenticated off-site progress.');
  }
  const known = indexEvidence(observed.series);
  const missing = new RegisterError('Source evidence is older than or conflicts with authenticated off-site progress.');
  for (const company of known.retired) {
    if (!current.retired.has(company)) throw missing;
  }
  for (const family of FAMILIES) {
    for (const [scope, floor] of known[family]) {
      if (floor.provisional || current.retired.has(floor.company)) continue;
      const recovered = current[family].get(scope);
      if (!recovered || recovered.provisional || recovered.number < floor.number) throw missing;
    }
  }
}

function aad(path: string): Buffer {
  return Buffer.from('mosaid-issued-number-register-v1:' + path);
}

function encrypt(canonical: string, key: Buffer, path: string): Buffer {
  const plain = Buffer.from(canonical);
  if (plain.length + MAGIC.length + NONCE_BYTES + TAG_BYTES > MAX_REGISTER_BYTES) {
    throw new RegisterError('Issued-number register exceeds the supported size.');
  }
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(aad(path));
  return Buffer.concat([MAGIC, nonce, cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
}

function decrypt(bytes: Buffer, key: Buffer, path: string): unknown {
  const headerLength = MAGIC.length + NONCE_BYTES;
  if (bytes.length <= headerLength + TAG_BYTES || bytes.length > MAX_REGISTER_BYTES || !bytes.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new RegisterError('Invalid encrypted issued-number register.');
  }
  const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(MAGIC.length, headerLength));
  decipher.setAAD(aad(path));
  decipher.setAuthTag(bytes.subarray(-TAG_BYTES));
  try {
    return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(headerLength, -TAG_BYTES)), decipher.final()]).toString('utf8'));
  } catch {
    throw new RegisterError('Issued-number register authentication failed.');
  }
}

function readRegister(bytes: Buffer, key: Buffer, path: string): Register {
  return boundRegister(decrypt(bytes, key, path), path);
}

function boundRegister(value: unknown, path: string): Register {
  const record = register(value);
  if (path !== registerPath(record)) throw new RegisterError('Issued-number register path does not match its contents.');
  return record;
}

export interface RegisterStore {
  read(path: string): Promise<Buffer | null>;
  publish(path: string, bytes: Buffer): Promise<void>;
  progressFiles(directory: string): Promise<string[]>;
  generationNames(directory: string): Promise<string[]>;
}

export function newestProgress(files: string[]): string[] {
  const current = files.filter(name => /^[0-9]{10,15}-(0|[1-9][0-9]{0,18})\.gcm$/.test(name))
    .sort((left, right) => {
      const [leftAt = '', leftRevision = ''] = left.slice(0, -4).split('-');
      const [rightAt = '', rightRevision = ''] = right.slice(0, -4).split('-');
      return rightAt.length - leftAt.length || rightAt.localeCompare(leftAt)
        || rightRevision.length - leftRevision.length || rightRevision.localeCompare(leftRevision);
    });
  const legacy = files.filter(name => name.endsWith('.gcm') && REVISION.test(name.slice(0, -4)))
    .sort((left, right) => right.length - left.length || right.localeCompare(left));
  return [...current, ...legacy];
}

function legacyProgress(value: Record<string, unknown>, path: string): Progress {
  if (Object.keys(value).length !== 8 || value.terminal !== false || value.target !== null
      || !object(value.series)) throw new RegisterError('Invalid legacy issued-number progress.');
  const ledger = new Map<string, { company_id: string; journal: string; fiscal_start: string; number: number }>();
  const physical = new Map<string, { company_id: string; bank_account_id: string; kind: string; series: string; first_number: string; last_number: string; number: string }>();
  for (const row of rows(value.series, 'ledger')) {
    if (Object.keys(row).length !== 5) invalidEvidence();
    id(row.entry_id);
    const scope = { company_id: id(row.company_id), journal: text(row.journal), fiscal_start: text(row.fiscal_start) };
    const key = json(scope);
    const number = integer(row.number);
    if ((ledger.get(key)?.number ?? -1) < number) ledger.set(key, { ...scope, number });
  }
  for (const row of rows(value.series, 'physical')) {
    const number = decimal(row.number);
    const first = decimal(row.first_number);
    const last = decimal(row.last_number);
    if (Object.keys(row).length !== 9 || first > number || last < number || typeof row.issued !== 'boolean'
        || (row.reservation !== null && !uuid(row.reservation))) invalidEvidence();
    const scope = { company_id: id(row.company_id), bank_account_id: id(row.bank_account_id), kind: text(row.kind),
      series: text(row.series), first_number: first.toString(), last_number: last.toString() };
    if (!row.issued && row.reservation !== null) continue;
    const key = json(scope);
    const current = physical.get(key);
    if (!current || BigInt(current.number) < number) physical.set(key, { ...scope, number: number.toString() });
  }
  const series = { ...value.series, ledger: [...ledger.values()], physical: [...physical.values()] };
  const record = register({ ...value, version: 2, observedAt: LEGACY_OBSERVATION, series });
  if (record.terminal || path !== `${progressDir(record)}/${record.revision}.gcm`) {
    throw new RegisterError('Legacy issued-number register path does not match its contents.');
  }
  return record;
}

async function progressAt(store: RegisterStore, path: string, key: Buffer): Promise<Progress> {
  const ciphertext = await store.read(path);
  if (!ciphertext) throw new RegisterError('Off-site progress is unavailable.');
  const value = decrypt(ciphertext, key, path);
  if (object(value) && value.version === 1) return legacyProgress(value, path);
  const record = boundRegister(value, path);
  if (record.terminal) throw new RegisterError('Expected a progress snapshot.');
  return record;
}

export async function readProgress(store: RegisterStore, path: string, key: Buffer): Promise<string> {
  const record = await progressAt(store, path, key);
  indexEvidence(record.series);
  return record.revision;
}

async function checkProgress(store: RegisterStore, record: Register, key: Buffer) {
  const directory = progressDir(record);
  const [file] = newestProgress(await store.progressFiles(directory));
  if (!file && record.terminal) throw new RegisterError('Verified progress for the source is unavailable. Numbering stays held.');
  const previous = file ? await progressAt(store, `${directory}/${file}`, key) : null;
  requireCoverage(record, previous);
  if (!record.terminal && previous) {
    if (record.observedAt < previous.observedAt || BigInt(record.revision) < BigInt(previous.revision)) {
      throw new RegisterError('Source observation is older than authenticated off-site progress.');
    }
    if (record.revision === previous.revision && json(record.series) !== json(previous.series)) {
      throw new RegisterError('Immutable source revision conflicts with authenticated off-site progress.');
    }
  }
}

function generations(record: Progress): string[] {
  return [...record.ancestors, record.generation];
}

function prefixOf(prefix: string[], whole: string[]): boolean {
  return prefix.length <= whole.length && prefix.every((part, index) => part === whole[index]);
}

function mergeProgress(latest: Progress, observations: Progress[]): Progress {
  const evidence = indexEvidence(latest.series);
  for (const progress of observations) {
    const older = indexEvidence(progress.series);
    for (const company of older.retired) evidence.retired.add(company);
    for (const family of FAMILIES) {
      for (const [scope, floor] of older[family]) {
        if (floor.provisional) continue;
        const current = evidence[family].get(scope);
        if (!current || current.provisional || current.number < floor.number) evidence[family].set(scope, floor);
      }
    }
  }
  const series: Register['series'] = Object.fromEntries(FAMILIES.map(family => [family,
    [...evidence[family].values()].filter(floor => !evidence.retired.has(floor.company)).map(floor => floor.row),
  ]));
  if (evidence.retired.size) series.retiredTestCompanies = [...evidence.retired].sort();
  return { ...latest, series };
}

/** An unreadable newest object never licenses an older one to release the hold on its own. */
export async function recoveryProgress(store: RegisterStore, target: Challenge, key: Buffer, dumpAt: string, archivedAncestors?: string[]): Promise<{
  lastKnown: Progress | null;
  usable: boolean;
}> {
  let generationIds: string[];
  let uncertain = false;
  try {
    generationIds = [...new Set(await store.generationNames(lineagePath(target.lineage)))].filter(uuid);
  } catch {
    generationIds = [target.generation];
    uncertain = true;
  }
  if (generationIds.length === 0) {
    generationIds = [target.generation];
    uncertain = true;
  }
  const observations: Progress[] = [];
  for (const generation of generationIds) {
    const directory = progressDir({ lineage: target.lineage, generation });
    try {
      const files = newestProgress(await store.progressFiles(directory));
      if (files.length === 0) uncertain = true;
      for (const file of files) {
        try {
          const observed = await progressAt(store, `${directory}/${file}`, key);
          indexEvidence(observed.series);
          observations.push(observed);
          break;
        } catch {
          uncertain = true;
        }
      }
    } catch {
      uncertain = true;
    }
  }
  const ordered = observations.sort((left, right) => right.ancestors.length - left.ancestors.length
    || right.observedAt.localeCompare(left.observedAt));
  const archivedHistory = archivedAncestors && [...archivedAncestors, target.generation];
  const newest = ordered.find(record => archivedHistory ? prefixOf(archivedHistory, generations(record))
    : generations(record).includes(target.generation));
  if (!newest) {
    if (!archivedHistory || !archivedAncestors) return { lastKnown: null, usable: false };
    const ancestors = ordered.filter(record => prefixOf(generations(record), archivedHistory));
    const oldestReadable = ancestors[0];
    if (!oldestReadable) return { lastKnown: null, usable: false };
    // Anchor known ancestor floors to the archive's trusted lineage, for checked counters only.
    const lowerBound = { ...oldestReadable, generation: target.generation, ancestors: archivedAncestors };
    return { lastKnown: mergeProgress(lowerBound, ancestors), usable: false };
  }

  const history = generations(newest);
  for (const observed of observations) {
    if (!prefixOf(generations(observed), history)) uncertain = true;
  }
  try {
    if (await store.read(retirementPath(newest))) uncertain = true;
  } catch {
    uncertain = true;
  }
  const lastKnown = mergeProgress(newest, observations);
  return { lastKnown, usable: !uncertain && newest.observedAt !== LEGACY_OBSERVATION && newest.observedAt >= dumpAt };
}

export function checkedCounters(value: unknown, target: Challenge, known: Register | null, required: boolean) {
  if (!object(value) || Object.keys(value).length !== 5 || value.version !== 2
      || value.checkedIssuedDocuments !== true || value.checkedPhysicalBooks !== true || !object(value.series)
      || terminalPath(challenge(value.target)) !== terminalPath(target)) {
    throw new RegisterError('Counters file must match this restore challenge and attest both issued documents and physical books.');
  }
  const counters = indexEvidence(value.series, true);
  if (known) {
    const observed = indexEvidence(known.series);
    let missingRequiredScope = false;
    for (const family of FAMILIES) {
      for (const floor of counters[family].values()) {
        if (observed.retired.has(floor.company)) throw new RegisterError('Counters file refers to a retired test company.');
      }
      for (const [scope, floor] of observed[family]) {
        if (floor.provisional) continue;
        const supplied = counters[family].get(scope);
        if (supplied && supplied.number < floor.number) {
          throw new RegisterError('Counters file lowers a known issued-number floor.');
        }
        if (required && !supplied) missingRequiredScope = true;
      }
    }
    if (missingRequiredScope) throw new RegisterError('Counters file omits a required issued-number scope.');
  }
  return value;
}

export function countersTemplate(target: Challenge, value: unknown) {
  if (!object(value)) invalidEvidence();
  const evidence = indexEvidence(value);
  const series = Object.fromEntries(FAMILIES.map(family => [family,
    [...evidence[family].values()].filter(floor => !floor.provisional).map(floor => floor.row),
  ]));
  return { version: 2, target, checkedIssuedDocuments: false, checkedPhysicalBooks: false, series };
}

function retirementFor(record: Terminal) {
  return {
    version: 1, lineage: record.lineage, generation: record.generation, target: record.target,
    terminalSha256: createHash('sha256').update(json(record)).digest('hex'),
  };
}

async function requireActiveWriter(store: RegisterStore, source: Register) {
  if (await store.read(retirementPath(source))) {
    throw new RegisterError('Writer generation is already retired off-site.');
  }
}

export async function verifySealSource(store: RegisterStore, snapshot: unknown, target: Challenge, key: Buffer) {
  const source = register(snapshot);
  if (source.terminal) throw new RegisterError('Expected a progress snapshot.');
  const candidate = requireTerminal({ ...source, terminal: true, target }, target);
  await requireActiveWriter(store, candidate);
  await checkProgress(store, candidate, key);
}

async function publishImmutable(store: RegisterStore, path: string, value: unknown, key: Buffer, conflict: string) {
  const canonical = json(value);
  const existing = await store.read(path);
  if (existing) {
    if (json(decrypt(existing, key, path)) !== canonical) throw new RegisterError(conflict);
    return;
  }
  const ciphertext = encrypt(canonical, key, path);
  await store.publish(path, ciphertext);
  const readback = await store.read(path);
  if (!readback?.equals(ciphertext)) throw new RegisterError('Off-site issued-number register differs on readback.');
}

export async function publishRegister(store: RegisterStore, value: unknown, key: Buffer): Promise<void> {
  const record = register(value);
  if (!record.terminal) await requireActiveWriter(store, record);
  await checkProgress(store, record, key);
  if (record.terminal) {
    await publishImmutable(store, retirementPath(record), retirementFor(record), key,
      'Immutable writer retirement conflicts with this terminal.');
  }
  await publishImmutable(store, registerPath(record), record, key,
    'Immutable issued-number register conflicts with its source.');
}

export async function readTerminal(store: RegisterStore, target: Challenge, key: Buffer): Promise<Terminal> {
  const path = terminalPath(target);
  const ciphertext = await store.read(path);
  if (!ciphertext) throw new RegisterError('Matching off-site terminal is unavailable. Numbering stays held.');
  const record = requireTerminal(readRegister(ciphertext, key, path), target);
  const retiredPath = retirementPath(record);
  const retired = await store.read(retiredPath);
  if (!retired) throw new RegisterError('Off-site writer retirement is unavailable. Numbering stays held.');
  if (json(decrypt(retired, key, retiredPath)) !== json(retirementFor(record))) {
    throw new RegisterError('Off-site writer retirement does not match this terminal.');
  }
  await checkProgress(store, record, key);
  return record;
}
