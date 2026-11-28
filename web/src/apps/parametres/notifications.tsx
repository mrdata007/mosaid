// Paramètres généraux › E-mails automatiques (design docs/superpowers/specs/2026-11-20-email-notifications-design.md).
// Owner: the company's master switch (turning it ON asks for a confirmation first: from then on e-mails leave
// by themselves), one switch per e-mail, the daily cap, the last sends (who, what, when, state; never an
// address; the time is the server's Casablanca text, the web converts nothing).
// Every member: their own digests (the Marchés digest with tenders.view; the daily summary for an owner).
import { mailOutboxList, mailPrefsGet, mailPrefsSet, mailSettingsGet, mailSettingsSet, type OpOutput } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useOp, useOpMutation } from '../../api/query';
import { ErrorState, Loading, useToast } from '../../views/states/states';

type Settings = OpOutput<typeof mailSettingsGet>;
type Switch = Exclude<keyof Settings, 'dailyCap'>;
const KIND_SWITCHES = [
  ['c1On', 'c1_reminder'],
  ['c2On', 'c2_quote'],
  ['c3On', 'c3_statement'],
  ['i1On', 'i1_owner'],
  ['m1On', 'm1_new'],
  ['m2On', 'm2_deadlines'],
] as const;

function Box({ title, desc, children }: { title: string; desc?: ReactNode; children?: ReactNode }) {
  return (
    <div className="o-settings__box">
      <div className="o-settings__left" />
      <div className="o-settings__right">
        <div className="o-settings__title">{title}</div>
        {desc !== undefined && <div className="o-settings__desc">{desc}</div>}
        {children}
      </div>
    </div>
  );
}

function Check({ label, checked, disabled, onChange }: { label: string; checked: boolean; disabled?: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="o-settings__desc mo-mail__check">
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} /> {label}
    </label>
  );
}

function OutboxList() {
  const { t } = useTranslation('parametres');
  const q = useOp(mailOutboxList, { limit: 100 });
  if (q.isPending) return <Loading rows={2} />;
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (q.data.length === 0) return <div className="o-settings__desc">{t('mail.outboxEmpty')}</div>;
  return (
    <table className="o-list__table mo-mail__outbox">
      <thead>
        <tr>
          <th>{t('mail.colWhen')}</th>
          <th>{t('mail.colWhat')}</th>
          <th>{t('mail.colWho')}</th>
          <th>{t('mail.colStatus')}</th>
        </tr>
      </thead>
      <tbody>
        {q.data.map((r) => (
          <tr key={r.id}>
            <td>{(r.sentLocal ?? r.createdLocal).replace('T', ' ')}</td>
            <td>{t(`mail.kinds.${r.kind}`)}</td>
            <td>{r.recipientName ?? '—'}</td>
            <td>{t(`mail.status.${r.status}`)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function CompanyBox() {
  const { t } = useTranslation('parametres');
  const { t: tv } = useTranslation('views');
  const toast = useToast();
  const q = useOp(mailSettingsGet, {});
  const set = useOpMutation(mailSettingsSet);
  const qc = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const [cap, setCap] = useState<string | null>(null);
  const [capBad, setCapBad] = useState(false);
  if (q.isPending) return <Loading rows={2} />;
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const s = q.data;
  const save = (fields: Partial<Settings>) =>
    set.mutate(
      { fields },
      {
        onSuccess: () => {
          void qc.invalidateQueries({ queryKey: [mailSettingsGet.name] });
          toast.success(tv('form.saved'));
        },
      },
    );
  const toggle = (key: Switch, v: boolean) => {
    if (key === 'masterOn' && v) return setConfirming(true);
    save({ [key]: v });
  };
  function saveCap(e: FormEvent) {
    e.preventDefault();
    const n = Number((cap ?? String(s.dailyCap)).trim());
    if (!Number.isInteger(n) || n < 1 || n > 5000) return setCapBad(true);
    setCapBad(false);
    save({ dailyCap: n });
  }
  return (
    <>
      <Box title={t('mail.companyTitle')} desc={t('mail.companyHelp')}>
        <Check label={t('mail.master')} checked={s.masterOn} disabled={set.isPending} onChange={(v) => toggle('masterOn', v)} />
        {confirming && (
          <div className="mo-mail__confirm" role="group">
            <div className="o-settings__desc">{t('mail.confirm')}</div>
            <button type="button" className="o-btn o-btn--primary" onClick={() => (setConfirming(false), save({ masterOn: true }))}>
              {t('mail.confirmYes')}
            </button>
            <button type="button" className="o-btn o-btn--secondary" onClick={() => setConfirming(false)}>
              {t('mail.confirmNo')}
            </button>
          </div>
        )}
        {KIND_SWITCHES.map(([key, kind]) => (
          <Check key={key} label={t(`mail.kinds.${kind}`)} checked={s[key]} disabled={set.isPending} onChange={(v) => toggle(key, v)} />
        ))}
        <form className="mo-mail__cap" onSubmit={saveCap} noValidate>
          <label className="o-settings__desc" htmlFor="mo-mail-cap">
            {t('mail.cap')}
          </label>
          <input
            id="mo-mail-cap"
            className="o-field__input"
            inputMode="numeric"
            value={cap ?? String(s.dailyCap)}
            onChange={(e) => (setCap(e.target.value.replace(/[^0-9]/g, '')), setCapBad(false))}
            aria-invalid={capBad}
          />
          <button type="submit" className="o-btn o-btn--secondary" disabled={set.isPending}>
            {t('mail.capSave')}
          </button>
        </form>
        {(capBad || set.isError) && (
          <div className="o-settings__desc mo-voice__error" role="alert">
            {capBad ? t('mail.capBad') : t('mail.error')}
          </div>
        )}
      </Box>
      <Box title={t('mail.outboxTitle')}>
        <OutboxList />
      </Box>
    </>
  );
}

function MineBox() {
  const { t } = useTranslation('parametres');
  const { t: tv } = useTranslation('views');
  const toast = useToast();
  const q = useOp(mailPrefsGet, {});
  const set = useOpMutation(mailPrefsSet);
  const qc = useQueryClient();
  if (q.isPending) return <Loading rows={1} />;
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const p = q.data;
  const save = (fields: { marchesDigest?: boolean; ownerSummary?: boolean }) =>
    set.mutate(
      { fields },
      {
        onSuccess: () => {
          void qc.invalidateQueries({ queryKey: [mailPrefsGet.name] });
          toast.success(tv('form.saved'));
        },
      },
    );
  return (
    <Box title={t('mail.mineTitle')} desc={p.canMarches || p.isOwner ? t('mail.mineHelp') : t('mail.mineNone')}>
      {p.canMarches && <Check label={t('mail.marchesDigest')} checked={p.marchesDigest} disabled={set.isPending} onChange={(v) => save({ marchesDigest: v })} />}
      {p.isOwner && <Check label={t('mail.ownerSummary')} checked={p.ownerSummary} disabled={set.isPending} onChange={(v) => save({ ownerSummary: v })} />}
      {set.isError && (
        <div className="o-settings__desc mo-voice__error" role="alert">
          {t('mail.error')}
        </div>
      )}
    </Box>
  );
}

/** The whole section: the company part for the owner only, then the person's own digests. */
export function MailSection({ isOwner }: { isOwner: boolean }) {
  return (
    <>
      {isOwner && <CompanyBox />}
      <MineBox />
    </>
  );
}
