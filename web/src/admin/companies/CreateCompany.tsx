// Create a company (slice A8, role admin, the program holding PIN_PEPPER): its name, the OWNER (from the signed
// order — his seat sleeps until staff call him back and make his own sheet) and the person who sets Mosaid up
// (admin of the company, his access sheet shown at once). From a demo request, the same form converts it
// (POST /demo-requests/:id/convert: the request becomes "converted" in the same transaction). A written reason,
// as every write. The sheet is shown once (SheetDialog) and kept nowhere.
import { AdminCreateCompanyAnswer, AdminSeat, type z } from '@erp/contract';
import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { AdminFailure, adminErrorKey } from '../api';
import { ReasonDialog } from '../ReasonDialog';
import { useAdminSession } from '../session';
import { SheetDialog } from './SheetDialog';

type Created = z.output<typeof AdminCreateCompanyAnswer>['data'];

/** The phone as it will be saved, or null when it is not a valid number. */
export function readPhone(raw: string): string | null {
  const r = AdminSeat.shape.phone.safeParse(raw);
  return r.success ? r.data : null;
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

export interface DemoSource {
  id: string;
  companyName: string;
}

export function CreateCompanyDialog({ demo, onClose, onCreated }: { demo?: DemoSource; onClose: () => void; onCreated?: () => void }) {
  const { t } = useTranslation('admin');
  const s = useAdminSession();
  const navigate = useNavigate();
  const ids = useId();
  const [name, setName] = useState(demo?.companyName ?? '');
  const [ownerName, setOwnerName] = useState('');
  const [ownerPhone, setOwnerPhone] = useState('');
  const [adminName, setAdminName] = useState('');
  const [phone, setPhone] = useState('');
  const [outsideVat, setOutsideVat] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [created, setCreated] = useState<Created | null>(null);
  const sending = useRef(false);

  const owner = { name: ownerName.trim(), phone: ownerPhone };
  const admin = { name: adminName.trim(), phone };
  const ownerRead = readPhone(ownerPhone);
  const adminRead = readPhone(phone);
  const ready =
    name.trim().length >= 1 && name.trim().length <= 120 && AdminSeat.safeParse(owner).success && AdminSeat.safeParse(admin).success && ownerRead !== adminRead;

  async function send(reason: string) {
    if (sending.current) return; // one write per click (a double click sends nothing more)
    sending.current = true;
    setFailure(null);
    try {
      const path = demo ? `/demo-requests/${encodeURIComponent(demo.id)}/convert` : '/companies';
      const r = await s.api.write<{ data: Created }>(path, { companyName: name.trim(), owner: { name: owner.name, phone: ownerRead }, admin: { name: admin.name, phone: adminRead }, outsideVat }, { reason });
      setCreated(r.data);
      onCreated?.();
    } catch (e) {
      if (e instanceof AdminFailure && e.code === 'no_session') return;
      setFailure(t(adminErrorKey(e)));
    } finally {
      sending.current = false;
    }
  }

  if (created) {
    const open = () => void navigate(`/entreprises/${created.companyId}`);
    return <SheetDialog name={admin.name} sheet={created.sheet} onClose={onClose} extra={{ label: t('sheet.openCompany'), onClick: open }} />;
  }

  return (
    <ReasonDialog title={demo ? t('onboarding.convertTitle', { company: demo.companyName }) : t('onboarding.createTitle')} ready={ready} onClose={onClose} onConfirm={(reason) => void send(reason)}>
      <p className="mo-adm-reason__help">{t('onboarding.help')}</p>
      {failure && (
        <p className="mo-adm-alert" role="alert">
          {failure}
        </p>
      )}
      <TextField id={`${ids}-n`} label={t('onboarding.companyName')} value={name} onChange={setName} max={120} />
      <TextField id={`${ids}-on`} label={t('onboarding.ownerName')} value={ownerName} onChange={setOwnerName} max={80} />
      <PhoneField id={`${ids}-op`} label={t('onboarding.ownerPhone')} hint={t('onboarding.ownerPhoneHint')} value={ownerPhone} onChange={setOwnerPhone} />
      <TextField id={`${ids}-an`} label={t('onboarding.adminName')} value={adminName} onChange={setAdminName} max={80} />
      <PhoneField id={`${ids}-ap`} label={t('onboarding.adminPhone')} hint={t('onboarding.phoneHint')} value={phone} onChange={setPhone} />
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
