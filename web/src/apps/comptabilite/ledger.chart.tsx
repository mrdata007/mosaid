// Comptabilité › Configuration › Plan comptable and Journaux (ledger.accounts, ledger.journals; ledger.view).
// The chart is the company's CGNC (about 890 rows) as an indented tree: classes open on a click, a search shows the
// matches flat. "Nouveau sous-compte" and "Modifier" (name, active) need ledger.setup and the PIN (ledger.account_save);
// a code is typed by the person, the database finds the parent and refuses a code that does not fit.
import { ledgerAccounts, ledgerAccountSave, ledgerJournals, type OpOutput } from '@erp/contract';
import { useId, useMemo, useState } from 'react';
import { useApiClient, useOp } from '../../api/query';
import { useLabel, usePermissions } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { Empty } from '../../views/states/states';
import { LedgerPage, QueryBody, Field, RefusalBox, lk, useLedgerWrite } from './ledger.shared';
import './ledger.css';
import '../../views/form/form.css';
import '../../views/list/list.css';
import './portfolio.css';

export type Account = OpOutput<typeof ledgerAccounts>[number];

/** Depth of every account from the parent links (a root = 0). */
export function depths(rows: Account[]): Map<string, number> {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const out = new Map<string, number>();
  const of = (r: Account): number => {
    const known = out.get(r.id);
    if (known !== undefined) return known;
    const parent = r.parentId ? byId.get(r.parentId) : undefined;
    const d = parent ? of(parent) + 1 : 0;
    out.set(r.id, d);
    return d;
  };
  for (const r of rows) of(r);
  return out;
}

/** The rows to draw: with a search, the matches (code starts with it or the name contains it); else the open tree. */
export function visibleAccounts(rows: Account[], open: ReadonlySet<string>, search: string): Account[] {
  const t = search.trim().toLowerCase();
  if (t) return rows.filter((r) => r.code.startsWith(t) || r.name.toLowerCase().includes(t));
  const byId = new Map(rows.map((r) => [r.id, r]));
  const shown = (r: Account): boolean => {
    if (!r.parentId) return true;
    const p = byId.get(r.parentId);
    return !p || (open.has(p.id) && shown(p));
  };
  return rows.filter(shown);
}

function AccountDialog({ account, onClose }: { account: Account | null; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const w = useLedgerWrite();
  const ids = useId();
  const [code, setCode] = useState('');
  const [name, setName] = useState(account?.name ?? '');
  const [active, setActive] = useState(account?.active ?? true);
  const [bad, setBad] = useState<string | null>(null);

  function submit() {
    const n = name.trim();
    if (!account && !/^[0-9]{1,10}$/.test(code)) return setBad('code');
    if (!n) return setBad('name');
    setBad(null);
    const fields = account ? { name: n, active } : { code, name: n };
    void w.run(() => client.callOp(ledgerAccountSave, { id: account?.id ?? null, fields }), onClose);
  }
  return (
    <Dialog
      title={label(lk(account ? 'chart.editTitle' : 'chart.newTitle'))}
      onClose={w.busy ? () => undefined : onClose}
      centered
      buttons={[
        { label: label(w.retryable ? lk('retry') : lk('save')), primary: true, disabled: w.locked, onClick: submit },
        { label: label(lk('cancel')), disabled: w.busy, onClick: onClose },
      ]}
    >
      <div className="o-money">
        {account ? (
          <p className="o-dialog__text">
            {account.code} {account.name}
          </p>
        ) : (
          <>
            <p className="o-dialog__text">{label(lk('chart.newBody'))}</p>
            <Field id={`${ids}-c`} labelKey={lk('chart.code')}>
              <input id={`${ids}-c`} className="o-field__input" inputMode="numeric" dir="ltr" aria-invalid={bad === 'code' || undefined} value={code} onChange={(e) => setCode(e.target.value.trim())} />
            </Field>
          </>
        )}
        <Field id={`${ids}-n`} labelKey={lk('chart.name')}>
          <input id={`${ids}-n`} className="o-field__input" maxLength={200} aria-invalid={bad === 'name' || undefined} value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        {account && (
          <label className="o-lg-check">
            <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> {label(lk('chart.active'))}
          </label>
        )}
        {bad && (
          <p className="o-money__refusal" role="alert">
            {label(lk(`chart.invalid.${bad}`))}
          </p>
        )}
        {w.busy && <p role="status">{label(lk('working'))}</p>}
        <RefusalBox refusal={w.refusal} />
      </div>
    </Dialog>
  );
}

export function PlanComptable() {
  const label = useLabel();
  const granted = usePermissions();
  const setup = granted.has('ledger.setup');
  const q = useOp(ledgerAccounts, {});
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [search, setSearch] = useState('');
  const [dialog, setDialog] = useState<{ account: Account | null } | null>(null);
  const searchId = useId();
  const rows = useMemo(() => q.data ?? [], [q.data]);
  const depth = useMemo(() => depths(rows), [rows]);
  const shown = useMemo(() => visibleAccounts(rows, open, search), [rows, open, search]);
  const toggle = (id: string) =>
    setOpen((o) => {
      const n = new Set(o);
      if (!n.delete(id)) n.add(id);
      return n;
    });
  return (
    <LedgerPage
      note={lk('chart.note')}
      buttons={
        setup && (
          <button type="button" className="o-btn o-btn--primary" onClick={() => setDialog({ account: null })}>
            {label(lk('chart.new'))}
          </button>
        )
      }
    >
      <div className="o-pf-bar">
        <div className="o-field">
          <label className="o-field__label" htmlFor={searchId}>
            {label(lk('chart.search'))}
          </label>
          <div className="o-field__value">
            <input id={searchId} className="o-field__input" type="search" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
        </div>
      </div>
      <QueryBody q={q} empty={label(lk('chart.empty'))}>
        {shown.length === 0 ? (
          <Empty help={label(lk('chart.noMatch'))} />
        ) : (
          <div className="o-pf-scroll">
            <table className="o-list o-pf-table" aria-label={label(lk('chart.title'))}>
              <thead>
                <tr>
                  <th>{label(lk('chart.code'))}</th>
                  <th>{label(lk('chart.name'))}</th>
                  <th>{label(lk('chart.kind'))}</th>
                  {setup && <th className="o-pf-col-days" />}
                </tr>
              </thead>
              <tbody>
                {shown.map((r) => (
                  <tr key={r.id} data-inactive={!r.active || undefined}>
                    <td dir="ltr" style={{ paddingInlineStart: `calc(var(--mo-s-4) * ${search ? 1 : (depth.get(r.id) ?? 0) + 1})` }}>
                      {r.isGroup && !search ? (
                        <button type="button" className="o-lg-twisty" aria-expanded={open.has(r.id)} onClick={() => toggle(r.id)}>
                          {open.has(r.id) ? '▾' : '▸'} {r.code}
                        </button>
                      ) : (
                        r.code
                      )}
                    </td>
                    <td data-strong={r.isGroup || undefined}>{r.name}</td>
                    <td>
                      {[r.isGroup && 'group', r.technical && 'technical', r.partnerKind && `partner.${r.partnerKind}`, !r.active && 'inactive'].filter((x): x is string => !!x).map((x) => (
                        <span key={x} className="o-lg-tag">
                          {label(lk(`chart.tag.${x}`))}
                        </span>
                      ))}
                    </td>
                    {setup && (
                      <td>
                        {!r.technical && (
                          <button type="button" className="o-btn o-btn--link" aria-label={`${label(lk('chart.edit'))} ${r.code}`} onClick={() => setDialog({ account: r })}>
                            {label(lk('chart.edit'))}
                          </button>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </QueryBody>
      {dialog && <AccountDialog key={dialog.account?.id ?? 'new'} account={dialog.account} onClose={() => setDialog(null)} />}
    </LedgerPage>
  );
}

export function Journaux() {
  const label = useLabel();
  const q = useOp(ledgerJournals, {});
  return (
    <LedgerPage note={lk('journals.note')}>
      <QueryBody q={q} empty={label(lk('journals.empty'))}>
        <div className="o-pf-scroll">
          <table className="o-list o-pf-table" aria-label={label(lk('journals.title'))}>
            <thead>
              <tr>
                <th className="o-pf-col-date">{label(lk('journals.code'))}</th>
                <th>{label(lk('journals.name'))}</th>
              </tr>
            </thead>
            <tbody>
              {(q.data ?? []).map((j) => (
                <tr key={j.id}>
                  <td dir="ltr">{j.code}</td>
                  <td>{j.name}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </QueryBody>
    </LedgerPage>
  );
}
