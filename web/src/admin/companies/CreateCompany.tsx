// Create a company (slice A8, role admin, the program holding PIN_PEPPER): its name, the OWNER (from the signed
// order — his seat sleeps until staff call him back and make his own sheet) and the person who sets Mosaid up
// (admin of the company, his access sheet shown at once). From a demo request, the same form converts it
// (POST /demo-requests/:id/convert: the request becomes "converted" in the same transaction). A written reason,
// as every write. The sheet is shown once (SheetDialog) and kept nowhere.
// 1360 (one-click conversion): from a demo request the dialog is a REVIEW screen — the whole file read-only, every
// field prefilled from it (company name, owner = the requester, his phone, the set-up person, "Hors TVA ?" = not
// charges VAT, the reason "Demande de démo du <date> (<company>)"), and "Le demandeur installe Mosaid lui-même"
// ticked by default: ONE seat (the owner, owner role) and his sheet at once (admin: null). Unticked = the two
// people as before. The review (GET /demo-requests/:id/review) blocks a phone that is already a login and asks the
// reason to say "ICE" / "mail" when the ICE is already converted or the e-mail already on an account (the server
// checks the same). Ali types nothing for a complete request.
import { AdminCreateCompanyAnswer, AdminSeat, type AdminDemoAnswer, type AdminDemoReviewAnswer, type z } from '@erp/contract';
import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { AdminFailure, adminErrorKey } from '../api';
import { DemoFile } from '../demo/DemoFile';
import { ReasonDialog } from '../ReasonDialog';
import { useAdminSession } from '../session';
import { Dialog } from '../../views/dialog/Dialog';
import { SheetDialog, sheetUntil } from './SheetDialog';

type Created = z.output<typeof AdminCreateCompanyAnswer>['data'];
type Review = z.output<typeof AdminDemoReviewAnswer>;
/** A demo request row (older answers may lack the 1360 fields: read with ?? null). */
export type DemoSource = z.output<typeof AdminDemoAnswer>['rows'][number];

/** The phone as it will be saved, or null when it is not a valid number. */
export function readPhone(raw: string): string | null {
  const r = AdminSeat.shape.phone.safeParse(raw);
  return r.success ? r.data : null;
}

const dayFmt = new Intl.DateTimeFormat('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Africa/Casablanca' });

/** The reason guard, the same whole-word rule as the database (1360, Fable F1). */
export const saysIce = (r: string) => /\bICE\b/i.test(r);
export const saysMail = (r: string) => /\be-?mails?\b/i.test(r);

/** "Demande de démo du 19/11/2026 (Essai Travaux SARL)" — the prefilled reason. */
export function demoReason(d: { createdAt: string; companyName: string }): string {
  const at = new Date(d.createdAt);
  const day = Number.isNaN(at.getTime()) ? d.createdAt : dayFmt.format(at);
  return `Demande de démo du ${day} (${d.companyName})`;
}

/** The form's starting values from a request (1360), for an answer to "is the requester the owner?" (Fable F2:
 * one person only when he IS the owner; null = not answered yet: the fields wait for Ali's Oui / Non). */
export function demoPrefill(d: DemoSource, isOwner: boolean | null) {
  const requester = `${d.firstName} ${d.lastName}`.trim();
  const setupSelf = (d.setupSelf ?? null) !== false;
  if (isOwner === null) return { ownerName: '', ownerPhone: '', onePerson: false, adminName: '', adminPhone: '' };
  if (!isOwner) {
    // the requester is not the owner: he is the set-up person; the owner is typed after the call-back
    return { ownerName: '', ownerPhone: '', onePerson: false, adminName: requester, adminPhone: d.phone ?? '' };
  }
  return {
    ownerName: requester,
    ownerPhone: d.phone ?? '',
    onePerson: setupSelf,
    adminName: setupSelf ? '' : (d.setupName ?? ''),
    adminPhone: setupSelf ? '' : (d.setupPhone ?? ''),
  };
}

function PhoneField({ id, label, hint, value, onChange }: { id: string; label: string; hint: string; value: string; onChange: (v: string) => void }) {
  const { t } = useTranslation('admin');
  const read = value.trim() === '' ? null : readPhone(value);
  return (
    <div className="mo-auth__field">
      <label htmlFor={id}>{label}</label>
      <input id={id} className="mo-adm-input" type="tel" inputMode="tel" autoComplete="off" dir="ltr" value={value} onChange={(e) => onChange(e.target.value)} />
      <p className="mo-adm-reason__help">
        {hint}
        {read && read !== value.trim() ? ` ${t('onboarding.phoneRead', { phone: read })}` : ''}
      </p>
    </div>
  );
}

function TextField({ id, label, value, onChange, max }: { id: string; label: string; value: string; onChange: (v: string) => void; max: number }) {
  return (
    <div className="mo-auth__field">
      <label htmlFor={id}>{label}</label>
      <input id={id} className="mo-adm-input" autoComplete="off" maxLength={max} value={value} onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}

/** The review's blocks and warnings for a request (1360). Loads only for a demo conversion. */
function ReviewNotes({ review, failed }: { review: Review | null; failed: boolean }) {
  const { t } = useTranslation('admin');
  if (failed) return <p className="mo-adm-reason__help">{t('review.unavailable')}</p>;
  if (!review) return null;
  return (
    <>
      {review.phoneTaken && (
        <p className="mo-adm-alert" role="alert">
          {t('review.phoneTaken', { company: review.phoneTaken.companyName ?? '?', phone: review.phoneTaken.phoneMasked ?? '' })}
        </p>
      )}
      {review.setupPhoneTaken && (
        <p className="mo-adm-alert" role="alert">
          {t('review.setupPhoneTaken', { company: review.setupPhoneTaken.companyName ?? '?', phone: review.setupPhoneTaken.phoneMasked ?? '' })}
        </p>
      )}
      {review.iceConverted.length > 0 && (
        <p className="mo-adm-alert" data-tone="warning">
          {t('review.iceConverted', { companies: review.iceConverted.map((x) => x.companyName).join(', ') })}
        </p>
      )}
      {review.emailOnAccount && (
        <p className="mo-adm-alert" data-tone="warning">
          {t('review.emailOnAccount')}
        </p>
      )}
      {review.siblings.length > 0 && (
        <div className="mo-auth__field">
          <p className="mo-adm-reason__help">{t('review.siblings')}</p>
          <ul className="mo-adm-siblings">
            {review.siblings.map((x) => (
              <li key={x.id}>
                {t('review.sibling', {
                  day: dayFmt.format(new Date(x.createdAt)),
                  company: x.companyName,
                  status: t(`demo.status_${x.status}`),
                  same: [x.sameEmail && t('demo.email'), x.sameIce && t('demo.ice'), x.samePhone && t('demo.phone')].filter(Boolean).join(', '),
                })}
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

/** 1380: the answer of the link mode: where the e-mail went (the address masked) and whether it left. Never the token. */
function LinkDialog({ created, name, onClose, onOpen }: { created: Created; name: string; onClose: () => void; onOpen: () => void }) {
  const { t } = useTranslation('admin');
  const a = created.activation ?? null;
  const sent = a?.status === 'sent';
  return (
    <Dialog
      title={sent ? t('onboarding.linkSentTitle') : t('onboarding.linkNotSentTitle')}
      onClose={onClose}
      centered
      buttons={[
        { label: t('sheet.openCompany'), primary: true, onClick: onOpen },
        { label: t('sheet.close'), onClick: onClose },
      ]}
    >
      <p role="note" data-testid="link-result">
        {a === null ? t('onboarding.linkReplay') : sent ? t('onboarding.linkSent', { email: a.emailMasked, name, until: sheetUntil(a.expiresAt) }) : t('onboarding.linkNotSent', { email: a.emailMasked })}
      </p>
    </Dialog>
  );
}

export function CreateCompanyDialog({ demo, onClose, onCreated }: { demo?: DemoSource; onClose: () => void; onCreated?: () => void }) {
  const { t } = useTranslation('admin');
  const s = useAdminSession();
  const navigate = useNavigate();
  const ids = useId();
  const [isOwner, setIsOwner] = useState<boolean | null>(demo ? (demo.requesterIsOwner ?? null) : true);
  const start = demo ? demoPrefill(demo, demo.requesterIsOwner ?? null) : null;
  const [name, setName] = useState(demo?.companyName ?? '');
  const [ownerName, setOwnerName] = useState(start?.ownerName ?? '');
  const [ownerPhone, setOwnerPhone] = useState(start?.ownerPhone ?? '');
  // 1360: one person by default for a demo request (the requester is the owner and sets Mosaid up himself)
  const [onePerson, setOnePerson] = useState(start?.onePerson ?? false);
  const [adminName, setAdminName] = useState(start?.adminName ?? '');
  const [phone, setPhone] = useState(start?.adminPhone ?? '');
  const [outsideVat, setOutsideVat] = useState(demo ? (demo.chargesVat ?? null) === false : false);
  // 1380: from a demo request, the person gets an e-mailed activation link (no sheet) when the program can send it
  const [sendLink, setSendLink] = useState(!!demo && s.canMail);
  const [failure, setFailure] = useState<string | null>(null);
  const [created, setCreated] = useState<Created | null>(null);
  const sending = useRef(false);
  // the review loads for a demo conversion only (the plain create form asks nothing more)
  const [review, setReview] = useState<Review | null>(null);
  const [reviewFailed, setReviewFailed] = useState(false);
  const demoId = demo?.id;
  const { api } = s;
  useEffect(() => {
    if (!demoId) return;
    let live = true;
    api.get<Review>(`/demo-requests/${encodeURIComponent(demoId)}/review`).then(
      (d) => live && setReview(d),
      () => live && setReviewFailed(true),
    );
    return () => {
      live = false;
    };
  }, [api, demoId]);

  const owner = { name: ownerName.trim(), phone: ownerPhone };
  const admin = { name: adminName.trim(), phone };
  const ownerRead = readPhone(ownerPhone);
  const adminRead = readPhone(phone);
  const seatsOk = onePerson
    ? AdminSeat.safeParse(owner).success
    : AdminSeat.safeParse(owner).success && AdminSeat.safeParse(admin).success && ownerRead !== adminRead;
  // blocks from the review: the request's phone (or the second person's) is already a login and is still the one used
  const blocked =
    !!review &&
    ((!!review.phoneTaken && !!demo?.phone && (ownerRead === demo.phone || (!onePerson && adminRead === demo.phone))) ||
      (!!review.setupPhoneTaken && !onePerson && !!demo?.setupPhone && adminRead === demo.setupPhone));
  const needIce = !!review && review.iceConverted.length > 0;
  const needMail = !!review && review.emailOnAccount;
  const ready = name.trim().length >= 1 && name.trim().length <= 120 && seatsOk && !blocked && isOwner !== null;

  /** Ali's answer to "is the requester the owner?" when the request did not say: the fields follow it. */
  function chooseOwner(v: boolean) {
    if (!demo) return;
    const p = demoPrefill(demo, v);
    setIsOwner(v);
    setOwnerName(p.ownerName);
    setOwnerPhone(p.ownerPhone);
    setOnePerson(p.onePerson);
    setAdminName(p.adminName);
    setPhone(p.adminPhone);
  }
  const askOwner = !!demo && (demo.requesterIsOwner ?? null) === null;

  async function send(reason: string) {
    if (sending.current) return; // one write per click (a double click sends nothing more)
    sending.current = true;
    setFailure(null);
    try {
      const path = demo ? `/demo-requests/${encodeURIComponent(demo.id)}/convert` : '/companies';
      const seats = { owner: { name: owner.name, phone: ownerRead }, admin: onePerson ? null : { name: admin.name, phone: adminRead } };
      // the link goes to the owner (he sets up himself, or case B), else to the set-up person (case C: the owner sleeps)
      const activation = demo && sendLink ? { activation: { to: onePerson || isOwner === true ? ('owner' as const) : ('admin' as const) } } : {};
      const r = await s.api.write<{ data: Created }>(path, { companyName: name.trim(), ...seats, outsideVat, ...activation }, { reason });
      setCreated(r.data);
      onCreated?.();
    } catch (e) {
      if (e instanceof AdminFailure && e.code === 'no_session') return;
      setFailure(t(adminErrorKey(e)));
    } finally {
      sending.current = false;
    }
  }

  if (created && created.activation !== undefined) {
    const open = () => void navigate(`/entreprises/${created.companyId}`);
    return <LinkDialog created={created} name={onePerson || isOwner === true ? owner.name : admin.name} onClose={onClose} onOpen={open} />;
  }

  if (created) {
    const open = () => void navigate(`/entreprises/${created.companyId}`);
    return <SheetDialog name={onePerson ? owner.name : admin.name} sheet={created.sheet} onClose={onClose} extra={{ label: t('sheet.openCompany'), onClick: open }} />;
  }

  return (
    <ReasonDialog
      title={demo ? t('onboarding.convertTitle', { company: demo.companyName }) : t('onboarding.createTitle')}
      ready={ready}
      onClose={onClose}
      onConfirm={(reason) => void send(reason)}
      {...(demo
        ? {
            initialReason: demoReason(demo),
            confirmLabel: t('onboarding.createAccount'),
            reasonCheck: (r: string) => (!needIce || saysIce(r)) && (!needMail || saysMail(r)),
          }
        : {})}
    >
      <p className="mo-adm-reason__help">{demo ? t('onboarding.reviewHelp') : t('onboarding.help')}</p>
      {failure && (
        <p className="mo-adm-alert" role="alert">
          {failure}
        </p>
      )}
      {demo && (
        <>
          <DemoFile row={demo} compact />
          <ReviewNotes review={review} failed={reviewFailed} />
          {(needIce || needMail) && <p className="mo-adm-reason__help">{t('review.reasonMustSay', { words: [needIce && 'ICE', needMail && 'e-mail'].filter(Boolean).join(' / ') })}</p>}
        </>
      )}
      <TextField id={`${ids}-n`} label={t('onboarding.companyName')} value={name} onChange={setName} max={120} />
      {askOwner && (
        <fieldset className="mo-auth__field mo-adm-choice">
          <legend>{t('onboarding.isOwnerQuestion')}</legend>
          <label className="mo-adm-check">
            <input type="radio" name={`${ids}-owner`} checked={isOwner === true} onChange={() => chooseOwner(true)} />
            {t('common.yes')}
          </label>
          <label className="mo-adm-check">
            <input type="radio" name={`${ids}-owner`} checked={isOwner === false} onChange={() => chooseOwner(false)} />
            {t('common.no')}
          </label>
          <p className="mo-adm-reason__help">{isOwner === null ? t('onboarding.isOwnerHelp') : isOwner ? t('onboarding.isOwnerYes') : t('onboarding.isOwnerNo')}</p>
        </fieldset>
      )}
      <TextField id={`${ids}-on`} label={t('onboarding.ownerName')} value={ownerName} onChange={setOwnerName} max={80} />
      <PhoneField id={`${ids}-op`} label={t('onboarding.ownerPhone')} hint={t('onboarding.ownerPhoneHint')} value={ownerPhone} onChange={setOwnerPhone} />
      {demo && (
        <div className="mo-auth__field">
          <label className="mo-adm-check">
            <input type="checkbox" checked={onePerson} onChange={(e) => setOnePerson(e.target.checked)} />
            {t('onboarding.selfSetup')}
          </label>
          <p className="mo-adm-reason__help">{onePerson ? t('onboarding.selfSetupHelp') : t('onboarding.twoPeopleHelp')}</p>
        </div>
      )}
      {!onePerson && (
        <>
          <TextField id={`${ids}-an`} label={t('onboarding.adminName')} value={adminName} onChange={setAdminName} max={80} />
          <PhoneField id={`${ids}-ap`} label={t('onboarding.adminPhone')} hint={t('onboarding.phoneHint')} value={phone} onChange={setPhone} />
        </>
      )}
      {demo && s.canMail && (
        <div className="mo-auth__field">
          <label className="mo-adm-check">
            <input type="checkbox" checked={sendLink} onChange={(e) => setSendLink(e.target.checked)} />
            {t('onboarding.sendLink')}
          </label>
          <p className="mo-adm-reason__help">
            {sendLink ? (onePerson || isOwner === true ? t('onboarding.sendLinkOwner') : t('onboarding.sendLinkAdmin')) : null} {t('onboarding.sendLinkHelp')}
          </p>
        </div>
      )}
      {/* 0759: "Hors TVA ?" - yes puts the company on cost basis 'ttc' at creation (like create-company --outside-vat) */}
      <div className="mo-auth__field">
        <label className="mo-adm-check">
          <input type="checkbox" checked={outsideVat} onChange={(e) => setOutsideVat(e.target.checked)} />
          {t('onboarding.outsideVat')}
        </label>
        <p className="mo-adm-reason__help">{t('onboarding.outsideVatHelp')}</p>
      </div>
    </ReasonDialog>
  );
}
