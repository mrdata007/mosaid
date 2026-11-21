import { createHmac, hkdfSync, randomUUID } from 'node:crypto';
import { bankAccountsAdd, bankAccountsDeactivate, bankAccountsEdit, bankAccountsList, bankAccountsSetDefault } from '@erp/contract';
import { ApiError } from '../errors.js';
import { encryptStream, newDataKey, unwrapKey, wrapKey } from '../files/crypto.js';
import { registerOp, type OpPreparation } from '../op-registry.js';
import { bool, idOf, str } from '../rows.js';

const guard = { permission: 'cash.manage' } as const;

async function sealRib(
  { conn, companyId, filesMasterKey }: OpPreparation,
  accountId: string,
  eventId: string,
  rib: string,
): Promise<[string, Buffer, string, string]> {
  if (!filesMasterKey) {
    await conn.query("SELECT app.require_permission('cash.manage')");
    throw new ApiError(500, 'internal');
  }
  const candidateId = randomUUID();
  const candidate = newDataKey();
  let candidateWrapped: string;
  try {
    candidateWrapped = wrapKey(filesMasterKey, companyId, candidateId, candidate);
  } finally {
    candidate.fill(0);
  }
  const [stored] = await conn.query<{ key_id: string; wrapped_key: string; company_id: string }>(
    'SELECT key_id::text, wrapped_key, company_id::text FROM app.bank_account_key($1, $2)',
    [candidateId, candidateWrapped],
  );
  if (!stored || stored.company_id !== companyId) throw new ApiError(500, 'internal');
  const dataKey = unwrapKey(filesMasterKey, companyId, stored.key_id, stored.wrapped_key);
  const plain = Buffer.from(rib, 'utf8');
  try {
    const context = ['mosaid-bank-rib-v1', companyId, accountId].join(':');
    const chunks: Buffer[] = [];
    for await (const part of encryptStream((async function* () { yield plain; })(), dataKey, context)) chunks.push(part);
    // Keyed to the existing master and scoped to company/event so random fresh
    // ciphertext and data-key retirement do not change the retry identity.
    const replayKey = Buffer.from(hkdfSync(
      'sha256', filesMasterKey.key, Buffer.alloc(0), Buffer.from('mosaid-bank-event-v1'), 32,
    ));
    try {
      const digest = createHmac('sha256', replayKey).update([companyId, eventId, rib].join(':')).digest('hex');
      return [stored.key_id, Buffer.concat(chunks), rib.replace(/[^0-9]/g, '').slice(-4), digest];
    } finally {
      replayKey.fill(0);
    }
  } finally {
    plain.fill(0);
    dataKey.fill(0);
  }
}

export const BANK_ACCOUNTS_ENTRIES = [
  registerOp(bankAccountsList, {
    guard,
    sql: 'SELECT id::text, label, bank_name, rib_last4, is_default, active FROM app.bank_accounts_list()',
    params: () => [],
    map: (rows) => rows.map((row) => ({
      id: str(row.id), label: str(row.label), bankName: str(row.bank_name), ribLast4: str(row.rib_last4),
      isDefault: bool(row.is_default), active: bool(row.active),
    })),
  }),
  registerOp(bankAccountsAdd, {
    guard,
    sql: 'SELECT app.bank_account_add_once($1, $2, $3, $4, $5, $6, $7, $8)::text AS id',
    async prepare(input, ctx) {
      const id = randomUUID();
      const sealed = await sealRib(ctx, id, input.clientEventId, input.rib);
      return [input.clientEventId, id, input.label, input.bankName, ...sealed];
    },
    map: idOf,
  }),
  registerOp(bankAccountsEdit, {
    guard,
    sql: 'SELECT app.bank_account_edit_once($1, $2, $3, $4, $5, $6, $7, $8)::text AS id',
    async prepare(input, ctx) {
      const sealed = input.rib === undefined
        ? [null, null, null, null]
        : await sealRib(ctx, input.accountId, input.clientEventId, input.rib);
      return [input.clientEventId, input.accountId, input.label, input.bankName, ...sealed];
    },
    map: idOf,
  }),
  registerOp(bankAccountsDeactivate, {
    guard,
    sql: 'SELECT app.bank_account_deactivate_once($1, $2)::text AS id',
    params: (input) => [input.clientEventId, input.accountId],
    map: idOf,
  }),
  registerOp(bankAccountsSetDefault, {
    guard,
    sql: 'SELECT app.bank_account_set_default_once($1, $2)::text AS id',
    params: (input) => [input.clientEventId, input.accountId],
    map: idOf,
  }),
] as const;
