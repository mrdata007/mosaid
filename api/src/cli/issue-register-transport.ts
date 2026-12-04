import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';

const MAGIC = Buffer.from('MSIREG1\0');
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const REVISION = /^(0|[1-9][0-9]{0,18})$/;
export const MAX_REGISTER_BYTES = 64 * 1024 * 1024;

export type Challenge = { version: 1; lineage: string; generation: string; target: string };
type RegisterBase = {
  version: 1;
  lineage: string;
  generation: string;
  ancestors: string[];
  revision: string;
  series: Record<string, unknown>;
};
type Progress = RegisterBase & { terminal: false; target: null };
type Terminal = RegisterBase & { terminal: true; target: Challenge };
type Register = Progress | Terminal;

export class RegisterError extends Error {}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function uuid(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}

export function challenge(value: unknown): Challenge {
  if (!object(value) || value.version !== 1 || Object.keys(value).length !== 4
      || !uuid(value.lineage) || !uuid(value.generation) || !uuid(value.target) || value.target === value.generation) {
    throw new RegisterError('Invalid restore challenge.');
  }
  return { version: 1, lineage: value.lineage, generation: value.generation, target: value.target };
}

export function register(value: unknown): Register {
  if (!object(value) || value.version !== 1 || Object.keys(value).length !== 8
      || !uuid(value.lineage) || !uuid(value.generation)
      || !Array.isArray(value.ancestors) || !value.ancestors.every(uuid)
      || typeof value.revision !== 'string' || !REVISION.test(value.revision)
      || !object(value.series)) {
    throw new RegisterError('Invalid issued-number register.');
  }
  const generations = new Set([...value.ancestors, value.generation]);
  if (generations.size !== value.ancestors.length + 1) throw new RegisterError('Invalid issued-number register ancestry.');
  const base = {
    version: 1 as const, lineage: value.lineage, generation: value.generation,
    ancestors: value.ancestors, revision: value.revision, series: value.series,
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
  return `issued-number-register/v1/${ref.lineage}/${ref.generation}`;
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

function registerPath(record: Register): string {
  return record.terminal ? terminalPath(record.target) : `${progressDir(record)}/${record.revision}.gcm`;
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

function indexEvidence(series: Register['series'], coveredRetirements?: ReadonlySet<string>) {
  const retiredIds = Object.hasOwn(series, 'retiredTestCompanies') ? series.retiredTestCompanies : [];
  if (!Array.isArray(retiredIds) || !retiredIds.every(uuid)) invalidEvidence();
  const retired = new Set(retiredIds);
  if (retired.size !== retiredIds.length) invalidEvidence();

  const activeCompany = (value: unknown): string | null => {
    const company = id(value);
    if (retired.has(company)) invalidEvidence();
    return coveredRetirements?.has(company) ? null : company;
  };
  const documents = new Map<string, { number: number; provisional: boolean }>();
  const contracts = new Map<string, number>();
  const ledger = new Map<string, string>();
  const physical = new Map<string, { book: string; number: bigint; issued: boolean; irreversible: boolean }>();
  const issuedFloors = new Map<string, bigint>();
  for (const row of rows(series, 'documents')) {
    const company = activeCompany(row.company_id);
    if (company === null) continue;
    const type = text(row.doc_type);
    const provisional = Object.hasOwn(row, 'provisional');
    if (provisional && (row.provisional !== true || (type !== 'sales_invoice' && type !== 'sales_credit_note'))) {
      invalidEvidence();
    }
    addEvidence(documents, [company, type, integer(row.year)], { number: integer(row.number), provisional });
  }
  for (const row of rows(series, 'contracts')) {
    const company = activeCompany(row.company_id);
    if (company === null) continue;
    addEvidence(contracts, [company, text(row.family), id(row.contract_id)], integer(row.number));
  }
  for (const row of rows(series, 'ledger')) {
    const company = activeCompany(row.company_id);
    if (company === null) continue;
    addEvidence(ledger, [company, text(row.journal), text(row.fiscal_start), integer(row.number)], id(row.entry_id));
  }
  for (const row of rows(series, 'physical')) {
    const company = activeCompany(row.company_id);
    if (company === null) continue;
    const number = decimal(row.number);
    const first = decimal(row.first_number);
    const last = decimal(row.last_number);
    if (first > number || last < number || typeof row.issued !== 'boolean'
        || (row.reservation !== null && !uuid(row.reservation))) invalidEvidence();
    const scope = [company, id(row.bank_account_id), text(row.kind), text(row.series)];
    const book = JSON.stringify([...scope, first.toString(), last.toString()]);
    addEvidence(physical, [...scope, number.toString()], {
      book, number, issued: row.issued, irreversible: row.issued || row.reservation === null,
    });
    if (row.issued && (issuedFloors.get(book) ?? -1n) < number) issuedFloors.set(book, number);
  }
  return { retired, documents, contracts, ledger, physical, issuedFloors };
}

function requireCoverage(candidate: Register, observed: Progress | null) {
  const current = indexEvidence(candidate.series);
  if (!observed) return;
  if (json(candidate.ancestors) !== json(observed.ancestors)) {
    throw new RegisterError('Source history conflicts with authenticated off-site progress.');
  }
  const known = indexEvidence(observed.series, current.retired);
  const missing = new RegisterError('Source evidence is older than or conflicts with authenticated off-site progress.');
  for (const company of known.retired) {
    if (!current.retired.has(company)) throw missing;
  }
  for (const [scope, document] of known.documents) {
    if (document.provisional) continue;
    const recovered = current.documents.get(scope);
    if (!recovered || recovered.provisional || recovered.number < document.number) throw missing;
  }
  for (const [scope, number] of known.contracts) {
    if ((current.contracts.get(scope) ?? -1) < number) throw missing;
  }
  for (const [scope, entry] of known.ledger) {
    if (current.ledger.get(scope) !== entry) throw missing;
  }
  for (const [scope, leaf] of known.physical) {
    // A reservation that never reached the printer can be released normally.
    if (!leaf.irreversible || (current.issuedFloors.get(leaf.book) ?? -1n) >= leaf.number) continue;
    const recovered = current.physical.get(scope);
    // Lost or spoiled leaves are excluded individually. Only an issued floor in the
    // original book range can cover an earlier issued number and all lower leaves.
    if (leaf.issued || !recovered?.irreversible || leaf.book !== recovered.book) throw missing;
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
  const record = register(decrypt(bytes, key, path));
  if (path !== registerPath(record)) throw new RegisterError('Issued-number register path does not match its contents.');
  return record;
}

export interface RegisterStore {
  read(path: string): Promise<Buffer | null>;
  publish(path: string, bytes: Buffer): Promise<void>;
  progressFiles(directory: string): Promise<string[]>;
}

export function newestProgress(files: string[]): string[] {
  return files.filter(name => name.endsWith('.gcm') && REVISION.test(name.slice(0, -4)))
    .sort((left, right) => right.length - left.length || right.localeCompare(left));
}

async function progressAt(store: RegisterStore, path: string, key: Buffer): Promise<Progress> {
  const ciphertext = await store.read(path);
  if (!ciphertext) throw new RegisterError('Off-site progress is unavailable.');
  const record = readRegister(ciphertext, key, path);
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
  if (!record.terminal && previous && BigInt(record.revision) < BigInt(previous.revision)) {
    throw new RegisterError('Source revision is older than authenticated off-site progress.');
  }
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

export async function readTerminal(store: RegisterStore, target: Challenge, key: Buffer): Promise<Register> {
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
