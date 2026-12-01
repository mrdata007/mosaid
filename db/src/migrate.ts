// Applies `NNNN_name.sql` files from a folder in order. Each file runs in its own transaction
// together with its schema_migrations row, so a broken file leaves no trace.
// Checksum = sha256 of the text with CRLF normalised to LF (repo lives on Windows + OneDrive).
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Db } from './db.js';

const FILE_RE = /^(\d{4})_([A-Za-z0-9_-]+)\.sql$/;

interface MigrationFile {
  version: string;
  name: string;
  sql: string;
  checksum: string;
}

export function checksum(text: string): string {
  return createHash('sha256').update(text.replace(/\r\n/g, '\n'), 'utf8').digest('hex');
}

async function loadFiles(dir: string): Promise<MigrationFile[]> {
  const entries = (await readdir(dir)).filter((f) => FILE_RE.test(f)).sort();
  const files: MigrationFile[] = [];
  const seen = new Set<string>();
  for (const file of entries) {
    const m = FILE_RE.exec(file);
    if (!m || m[1] === undefined || m[2] === undefined) continue;
    if (seen.has(m[1])) throw new Error(`duplicate migration version ${m[1]}`);
    seen.add(m[1]);
    const sql = await readFile(join(dir, file), 'utf8');
    files.push({ version: m[1], name: m[2], sql, checksum: checksum(sql) });
  }
  return files;
}

/** Applies pending migrations. Returns the versions applied by this call. */
export async function migrate(db: Db, dir: string): Promise<string[]> {
  await db.exec(`
    CREATE TABLE IF NOT EXISTS public.schema_migrations (
      version text PRIMARY KEY,
      name text NOT NULL,
      checksum text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    );
  `);

  const files = await loadFiles(dir);
  const applied = new Map(
    (await db.query<{ version: string; checksum: string }>('SELECT version, checksum FROM public.schema_migrations')).map(
      (r) => [r.version, r.checksum],
    ),
  );
  // 0324 restates the UBL reader from 0542 and reads the issued evidence from 0543.
  const ledgerSales = files.findIndex(f => f.version === '0324' && f.name === 'sales_vat_exemptions');
  if (ledgerSales !== -1) {
    let after = ledgerSales;
    for (const [version, name] of [['0542', 'invoice_ubl_source'], ['0543', 'sales_invoice_vat_evidence']] as const) {
      const index = files.findIndex(f => f.version === version && f.name === name);
      if (index === -1 && !applied.has(version)) throw new Error(`0324 requires ${version}_${name}`);
      after = Math.max(after, index);
    }
    if (after > ledgerSales) {
      const [file] = files.splice(ledgerSales, 1);
      files.splice(after, 0, file!);
    }
  }

  // 0329 combines the supplier credit review with Wave 1's legal card and PO attachment rules.
  const settlement = files.findIndex(f => f.version === '0329' && f.name === 'settlement_journals_and_vat');
  const wave1Checks = Math.max(
    files.findIndex(f => f.version === '0563' && f.name === 'company_legal_check_and_invoicing_status'),
    files.findIndex(f => f.version === '0564' && f.name === 'supplier_bill_fixes'),
  );
  if (settlement !== -1 && wave1Checks > settlement) {
    const [file] = files.splice(settlement, 1);
    files.splice(wave1Checks, 0, file!);
  }

  // 0331 replaces the historical VAT helper installed by the deferred 0329.
  const postedVat = files.findIndex(f => f.version === '0331' && f.name === 'vat_posted_account_history');
  if (postedVat !== -1) {
    const prerequisite = files.findIndex(f => f.version === '0329' && f.name === 'settlement_journals_and_vat');
    if (prerequisite === -1 && !applied.has('0329')) throw new Error('0331 requires 0329_settlement_journals_and_vat');
    if (prerequisite > postedVat) {
      const [file] = files.splice(postedVat, 1);
      files.splice(prerequisite, 0, file!);
    }
  }

  // 0945 (the AI wall on payroll ledger entries) uses the payroll wall of 0950 and restates app.ledger_checks and
  // app._ledger_checks_payroll from 0961: on a fresh install it runs right after 0961 (0961 would otherwise replace them).
  const aiLedgerWall = files.findIndex(f => f.version === '0945' && f.name === 'ledger_ai_payroll_wall');
  if (aiLedgerWall !== -1) {
    const payrollChecks = files.findIndex(f => f.version === '0961' && f.name === 'payroll_post_reads_checks');
    if (payrollChecks === -1 && !applied.has('0961')) throw new Error('0945 requires 0961_payroll_post_reads_checks');
    if (payrollChecks > aiLedgerWall) {
      const [file] = files.splice(aiLedgerWall, 1);
      files.splice(payrollChecks, 0, file!);
    }
  }

  // Each published preview may advance only to the reviewed file for that version.
  // Validate the entire set before any SQL runs. Unknown changes remain fatal.
  const previews: Record<string, { name: string; current: string; previous: string[] }> = {
    '0318': { name: 'ledger_vat_frozen_rates', current: '3d1befd5598628a156eace729011333e6ee0981f1a6ec6e864cbf2060a497aeb', previous: [
      '8716ad629721f579421b9cb598c6714108acfa3426a13b1788d2b892d25a43ff',
    ] },
    '0324': { name: 'sales_vat_exemptions', current: '4748c3adfba6f441f8a0caee8ef7a89c1a9cf8da195ca8812f9c549377d5ed80', previous: [
      '52ec02d34533903b2b352ccf9b6487499f128f5d128fca1c9d3d0ccf17c6ac0f',
      'a600102e6d0125c2f50c00866e8d0b9bf80e7133171daf8a15f454612ddd1235',
      '16f81d287e0c9ae21aa28992da92f3ce363008c5c2ec8343d98d508acc58517d',
      '81435d0890a0e5f911bba20a67ee68e6b4d36b8aea1e14b7aae7fc256178e78d',
    ] },
    '0325': { name: 'ras_receivable_routing', current: '36969415c848d4d138274b0f3b1793bcfb2e92e0c53fd2aef982447ca30ea4a5', previous: [
      '064d1ce8655e3d72c9b6688a93688e739b8bb6905ace22089e2018481bb91266',
      'eeb5449acba0ad9624c97aee7091bdb1bbbdc7c1c06afa3bcd48753edb3de280',
    ] },
    '0326': { name: 'vat_filing_and_ras', current: '4c759d90525162ed72f91ee2cc5bdbbc1bec48bc171ba266a49746661e209a7d', previous: [
      '20377ff810419ab7b5ea9b9c2bb90139c23708b84810de118c7fc42d43959a61',
      '4a08362f20abb4759546369669982403269cc47262252a483914a9966a400db0',
    ] },
    '0327': { name: 'cgi_settlement_math', current: '763c6540d76f1bb08f8601fc015b7f423f6bb4caf6fdeee3c045bb521640281e', previous: [
      'a1c69036e1ff2aca1a1047cd4c2e7209c92da43732edd6e6917f29551221ff2e',
      'aaf25821c8ff9d11f8161764604c43fcf5e38136ab1d012add212c12cd5eebd5',
      '79c4a6bb477408f7998621a98b31ecf5946b18354bbf1d91bdfde68069e2d8e9',
      'f1c1ae6b3a1cc8fef19447c38af8daac5fca1b7a2a8783e34f252038ef9e95ca',
    ] },
    '0328': { name: 'locked_payment_settlement', current: '5b6f3a48a2dd4b8d3f5c7a29fac3e4345ded80c121d78bc0dbf0fd12ff359d68', previous: [
      '00524eda77df49207d635ffb6554c062e28ca9bd44feee09ffcf594b5d85ecb1',
      'e059e5747986230474cf77271d0d3a7ad59aed1f7debfbdaae84ece63779a9ca',
      '90a008361eaac9a2dd024052c247acd8b9b059101a363d6b378f59ec061a8b05',
      'dcb953b664180213c3c6c9875f00b2e9de6276fc98cd3781a04f2b0e56181716',
      '5b474e9cfd278b78342cfefed05b06ea664b8774b2feeffdf1bf87388dc4b931',
      '39bd817d200cbbf267f6d7228213ac09c136753e92015c6a2ed0affd86380d9f',
      '509f766d7fe3a9e534b2a478251fea94389ea332220080d29bb909cbe2a0ab96',
      '3bc481722d978a54618ed1404100c15c5156ebf425b94000afee61fd7dd5a6b1',
    ] },
    '0329': { name: 'settlement_journals_and_vat', current: '04db027a43c28d7b88f6dc99e2e93024494517a05e191522ff533627adc33ed6', previous: [
      '9b09200b62927dd38766939567dc5967cf9162a287d93cef3ee8adbefcf22e43',
      'd06e526f2b3e47ff027b5eb2a3fa950c4244248e1686a698cda9a76001331a78',
      'bff9be6f887735149ad8833799680eb4fe26d66a2b217d392e68f4afa380e581',
      '76030cacf0dfea23cb1321d5edc25204c19e4e9941d74bb47ea0e1f995d0ce40',
      '91c9442e24ec12f32775cc069d4c5c1dab6881cf25584fa9347256aa137d14a3',
      'b15bc95bd2c9fba619c1cafaeeb6442dac701606934037947505988e0c58a2e8',
      '637b0f8117a1272f83431e7df044d79c780e6c42193ba6c5fd78a6e003ebb410',
      'f6f14122ea4ec5ec0ebfcb7af3a2dd82b5cb8ee7fd23091eb1699a9a74ee6b7d',
      'b3f378ffaa68844adc6b2c672b641e867d3ea1189b408517cbfb03a471997989',
      '296dcdacff18f116bc3f3a90673ff0bb271c06ffd9c799026ce962bc3b0f16bd',
    ] },
  };
  const superseded = new Map<string, string>();
  for (const f of files) {
    const prev = applied.get(f.version);
    if (prev === undefined || prev === f.checksum) continue;
    const known = previews[f.version];
    if (known?.name !== f.name || known.current !== f.checksum || !known.previous.includes(prev)) {
      throw new Error('migration_changed');
    }
    superseded.set(f.version, prev);
  }

  const done: string[] = [];
  for (const f of files) {
    const previous = superseded.get(f.version);
    if (applied.has(f.version) && previous === undefined) continue;
    const changesSalesBasis = f.version === '0324' && f.name === 'sales_vat_exemptions';
    await db.exec(changesSalesBasis ? 'BEGIN ISOLATION LEVEL REPEATABLE READ' : 'BEGIN');
    try {
      if (changesSalesBasis) {
        await db.exec('LOCK TABLE public.invoice_lines IN ACCESS EXCLUSIVE MODE; LOCK TABLE public.vat_returns IN SHARE MODE');
      }
      if (previous !== undefined) {
        const [locked] = await db.query<{ checksum: string }>(
          'SELECT checksum FROM public.schema_migrations WHERE version=$1 FOR UPDATE', [f.version],
        );
        if (locked?.checksum === f.checksum) {
          await db.exec('COMMIT');
          continue;
        }
        if (locked?.checksum !== previous) throw new Error('migration_changed');
        // 0326 already installed the checkpoint-aware filer. Replaying 0325 on
        // that installation could replace the later settlement rules from 0329.
        const filerAlreadyUpgraded = f.version === '0325' && (await db.query(
          "SELECT 1 FROM public.schema_migrations WHERE version='0326'",
        )).length > 0;
        if (!filerAlreadyUpgraded) await db.exec(f.sql);
        await db.query('UPDATE public.schema_migrations SET checksum=$2 WHERE version=$1', [f.version, f.checksum]);
      } else {
        await db.exec(f.sql);
        await db.query('INSERT INTO public.schema_migrations (version, name, checksum) VALUES ($1, $2, $3)', [
          f.version,
          f.name,
          f.checksum,
        ]);
      }
      await db.exec('COMMIT');
    } catch (err) {
      await db.exec('ROLLBACK');
      throw err;
    }
    done.push(f.version);
  }
  return done;
}
