// Paramètres généraux › E-mails automatiques (design docs/superpowers/specs/2026-11-20-email-notifications-design.md).
// Owner: the company's master switch (turning it ON asks for a confirmation first: from then on e-mails leave
// by themselves), one switch per e-mail, the daily cap, the last sends (who, what, when, state; never an
// address; the time is the server's Casablanca text, the web converts nothing).
// Every member: their own digests (the Marchés digest with tenders.view; the daily summary for an owner).
import {
  collectionSettingsGet,
  collectionSettingsSet,
  mailOutboxList,
  mailPrefsGet,
  mailPrefsSet,
  mailSettingsGet,
  mailSettingsSet,
  type OpOutput,
} from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useOp, useOpMutation } from '../../api/query';
import { formatDateValue } from '../../views/list/widgets';
import { ErrorState, Loading, useToast } from '../../views/states/states';
import '../comptabilite/relances.css';
import './outbox-time.css';
import { normalizeNumberText } from '../../views/form/parse';
import { InfoHint } from '../../views/info/InfoHint';

type Settings = OpOutput<typeof mailSettingsGet>;
type Switch = Exclude<keyof Settings, 'dailyCap'>;
const KIND_SWITCHES = [
  ['c1On', 'c1_reminder'],
  ['c2On', 'c2_quote'],
  ['c3On', 'c3_statement'],
  ['i1On', 'i1_owner'],
  ['m1On', 'm1_new'],
  ['m2On', 'm2_deadlines'],
  ['instrumentsOn', 'instrument_due'],
] as const;

/** `desc` stays written; `info`, a pure explanation, opens from the "i" after the title (views/info/InfoHint). */
function Box({ title, desc, info, children }: { title: string; desc?: ReactNode; info?: ReactNode; children?: ReactNode }) {
  return (
    <div className="o-settings__box">
      <div className="o-settings__left" />
      <div className="o-settings__right">
        {info === undefined ? (
          <div className="o-settings__title">{title}</div>
        ) : (
          <div className="o-settings__head">
            <div className="o-settings__title">{title}</div>
            <InfoHint label={title}>{info}</InfoHint>
          </div>
        )}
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

function OutboxTime({ local }: { local: string }) {
  // The server has already converted this timestamp to Casablanca time.
  return <time dateTime={local} dir="ltr">{formatDateValue(local.slice(0, 10))} {local.slice(11, 16)}</time>;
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
            <td><OutboxTime local={r.sentLocal ?? r.createdLocal} /></td>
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

function CollectionBox() {
  const { t } = useTranslation('parametres');
  const { t: tv } = useTranslation('views');
  const toast = useToast();
  const qc = useQueryClient();
  const q = useOp(collectionSettingsGet, {});
  const set = useOpMutation(collectionSettingsSet);
  const [stepInputs, setStepInputs] = useState<[string, string, string] | null>(null);
  const [stepsBad, setStepsBad] = useState(false);

  if (q.isPending) return <Loading rows={2} />;
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const s = q.data;
  const currentSteps: [string, string, string] = stepInputs ?? [
    String(s.steps[0] ?? 7),
    String(s.steps[1] ?? 30),
    String(s.steps[2] ?? 60),
  ];

  const save = (fields: Parameters<typeof set.mutate>[0]['fields']) =>
    set.mutate(
      { fields },
      {
        onSuccess: () => {
          void qc.invalidateQueries({ queryKey: [collectionSettingsGet.name] });
          toast.success(tv('form.saved'));
        },
      },
    );

  function saveSteps(e: FormEvent) {
    e.preventDefault();
    const nums = currentSteps.map((v) => Number(normalizeNumberText(v)));
    const ok =
      nums.every((n) => Number.isInteger(n) && n >= 1 && n <= 365) &&
      nums[0]! < nums[1]! &&
      nums[1]! < nums[2]!;
    if (!ok) {
      setStepsBad(true);
      return;
    }
    setStepsBad(false);
    setStepInputs(null);
    save({ steps: nums });
  }

  return (
    <Box title={t('collection.title')} info={t('collection.help')}>
      <Check
        label={t('collection.enabled')}
        checked={s.enabled}
        disabled={set.isPending}
        onChange={(v) => save({ enabled: v })}
      />
      <div className="mo-col-modes" role="radiogroup" aria-label={t('collection.modeLabel')}>
        <button
          type="button"
          className="mo-col-mode"
          data-active={s.mode === 'prepare' ? 'true' : undefined}
          disabled={set.isPending}
          onClick={() => save({ mode: 'prepare' })}
        >
          {t('collection.modePrepare')}
        </button>
        <button
          type="button"
          className="mo-col-mode"
          data-active={s.mode === 'auto_email' ? 'true' : undefined}
          disabled={set.isPending}
          onClick={() => save({ mode: 'auto_email' })}
        >
          {t('collection.modeAuto')}
        </button>
      </div>
      <form onSubmit={saveSteps} noValidate>
        <div className="o-settings__desc">{t('collection.stepsLabel')}</div>
        <div className="mo-col-steps">
          {([0, 1, 2] as const).map((idx) => (
            <div key={idx} className="mo-col-tile">
              <label className="mo-col-tile__unit" htmlFor={`mo-col-step-${idx}`}>
                {t('collection.stepTitle', { index: idx + 1 })}
              </label>
              <input
                id={`mo-col-step-${idx}`}
                className="mo-col-tile__input"
                dir="ltr"
                inputMode="numeric"
                value={currentSteps[idx]}
                aria-invalid={stepsBad}
                onChange={(e) => {
                  const next: [string, string, string] = [...currentSteps];
                  next[idx] = e.target.value.replace(/[^0-9]/g, '');
                  setStepInputs(next);
                  setStepsBad(false);
                }}
              />
              <span className="mo-col-tile__unit">{t('collection.daysUnit')}</span>
            </div>
          ))}
        </div>
        <button type="submit" className="o-btn o-btn--secondary" disabled={set.isPending}>
          {t('collection.stepsSave')}
        </button>
      </form>
      <Check
        label={t('collection.attachPdf')}
        checked={s.attachPdf}
        disabled={set.isPending}
        onChange={(v) => save({ attachPdf: v })}
      />
      {(stepsBad || set.isError) && (
        <div className="o-settings__desc mo-voice__error" role="alert">
          {stepsBad ? t('collection.stepsBad') : t('mail.error')}
        </div>
      )}
    </Box>
  );
}

/** The whole section: the company part for the owner only, then the person's own digests. */
export function MailSection({ isOwner }: { isOwner: boolean }) {
  return (
    <>
      {isOwner && <CollectionBox />}
      {isOwner && <CompanyBox />}
      <MineBox />
    </>
  );
}
