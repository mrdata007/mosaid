// Paramètres › Utilisateurs › Nouveau: a person (people.create: name, mobile number, role, face photo; the face is
// what the person touches to log in) or the shop phone account (people.create_shop: a label and a draft-only
// role). No e-mail invitation (P-01 "Inviter" is not built): the new person's phone is added afterwards from the
// form, with a one-time link / QR shown on the screen. Both ops ask the admin's PIN again.
import { meCompany, peopleCreate, peopleCreateShop, rolesAssignable } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { ApiFailure } from '../../api/errors';
import { useApiClient, useOp } from '../../api/query';
import { AccessSheetDialog } from '../../auth/AccessSheetDialog';
import { useSession } from '../../auth/session';
import { Breadcrumbs } from '../../shell/ActionPage';
import { leaveTo } from '../../shell/in-app-history';
import { ControlPanel } from '../../views/ControlPanel';
import { ErrorState } from '../../views/states/states';
import { normalizePhone, roleChoices, roleLabel, withoutPackRoles } from './logic';
import { FacePicker, Field, uploadFace } from './ui';

const REFUSALS = ['phone_taken', 'forbidden_role', 'owner_role_not_assignable', 'draft_only_role', 'role_inactive'] as const;

export function NewPersonPage() {
  const { t } = useTranslation('parametres');
  const client = useApiClient();
  const session = useSession();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const roles = useOp(rolesAssignable, {});
  const ids = { name: useId(), phone: useId(), role: useId() };
  const [shop, setShop] = useState(false);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [roleId, setRoleId] = useState('');
  const [face, setFace] = useState<File | null>(null);
  const [fileId, setFileId] = useState(() => crypto.randomUUID());
  const uploaded = useRef<string | null>(null);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);
  // a person just added: the page asks how to give the access (the sheet) or "plus tard"
  const [added, setAdded] = useState<{ id: string; name: string } | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);

  const company = useOp(meCompany, {});
  // 0175: no Chef de chantier to give while the construction pack is off
  const choices = withoutPackRoles(roleChoices(roles.data ?? [], shop), company.data?.constructionPack ?? true);
  const e164 = normalizePhone(phone);
  const errors = {
    name: name.trim() === '' ? t('newPerson.required') : null,
    phone: !shop && e164 === null ? t(phone.trim() ? 'newPerson.badPhone' : 'newPerson.required') : null,
    role: choices.some((r) => r.id === roleId) ? null : t('newPerson.required'),
  };
  const ok = Object.values(errors).every((x) => x === null);

  const openForm = (id: string) => navigate(`/a/parametres/utilisateurs/${encodeURIComponent(id)}`, { replace: true });

  async function save() {
    setTried(true);
    if (!ok || busy) {
      if (!busy) document.getElementById(errors.name ? ids.name : errors.phone ? ids.phone : ids.role)?.focus();
      return;
    }
    setBusy(true);
    setFailure(null);
    try {
      let id: string;
      if (shop) id = (await client.callOp(peopleCreateShop, { label: name.trim(), roleId })).id;
      else {
        if (face) uploaded.current ??= await uploadFace(session.transport, fileId, face);
        id = (await client.callOp(peopleCreate, { displayName: name.trim(), phone: e164!, roleId, facePhotoPath: face ? uploaded.current : null })).id;
      }
      await queryClient.invalidateQueries();
      // a person gets the next-step choice; a shop phone has no access sheet, its form is where a device is added
      if (shop) openForm(id);
      else setAdded({ id, name: name.trim() });
    } catch (e) {
      setFailure(e);
    } finally {
      setBusy(false);
    }
  }

  const refusal = failure instanceof ApiFailure && (REFUSALS as readonly string[]).includes(failure.code) ? t(`newPerson.refused.${failure.code as (typeof REFUSALS)[number]}`) : failure instanceof Error && (failure.message === 'too_large' || failure.message === 'unsupported') ? t(`newPerson.${failure.message}`) : undefined;
  const show = (e: string | null) => (tried ? e : null);
  if (added)
    return (
      <div className="o-form-view mo-new-person" data-bureau="form">
        <ControlPanel start={<Breadcrumbs crumbs={[{ label: t('menu.utilisateurs'), to: '/a/parametres/utilisateurs' }, { label: t('newPerson.title') }]} heading={false} />} />
        <div className="o-form-bg">
          <div className="o-sheet mo-admin__sheet">
            <h1 className="o-sheet__title">{t('newPerson.next.title', { name: added.name })}</h1>
            <p className="o-settings__desc">{t('newPerson.next.help')}</p>
            <div className="o-sheet__group">
              <button type="button" className="o-btn o-btn--primary" onClick={() => setSheetOpen(true)}>
                {t('newPerson.next.give')}
              </button>
              <button type="button" className="o-btn o-btn--secondary" onClick={() => openForm(added.id)}>
                {t('newPerson.next.later')}
              </button>
              <p className="o-settings__desc">{t('newPerson.next.laterHelp')}</p>
            </div>
          </div>
        </div>
        {sheetOpen && <AccessSheetDialog rec={{ userId: added.id, displayName: added.name }} onClose={() => openForm(added.id)} />}
      </div>
    );
  return (
    <div className="o-form-view mo-new-person" data-bureau="form">
      <ControlPanel
        start={
          <>
            <button type="button" className="o-btn o-btn--primary" disabled={busy} onClick={() => void save()}>
              {t('newPerson.save')}
            </button>
            <button type="button" className="o-btn o-btn--secondary" disabled={busy} onClick={() => leaveTo(navigate, '/a/parametres/utilisateurs')}>
              {t('newPerson.cancel')}
            </button>
            <Breadcrumbs crumbs={[{ label: t('menu.utilisateurs'), to: '/a/parametres/utilisateurs' }, { label: t('newPerson.title') }]} heading={false} />
          </>
        }
      />
      <div className="o-form-bg">
        <div className="o-sheet mo-admin__sheet">
          <div className="o-sheet__radio" role="radiogroup" aria-label={t('newPerson.kind')}>
            {(['person', 'shop'] as const).map((x) => (
              <label key={x} className="o-radio">
                <input
                  type="radio"
                  name="new-person-kind"
                  checked={shop === (x === 'shop')}
                  disabled={busy}
                  onChange={() => {
                    setShop(x === 'shop');
                    setRoleId('');
                  }}
                />
                {t(`users.kind.${x}`)}
              </label>
            ))}
          </div>
          <h1 className="o-sheet__title">{t('newPerson.title')}</h1>
          <p className="o-settings__desc">{t(shop ? 'newPerson.helpShop' : 'newPerson.help')}</p>
          {failure !== null && <ErrorState error={failure} message={refusal} />}
          {roles.error && <ErrorState error={roles.error} onRetry={() => void roles.refetch()} />}
          <div className="o-sheet__groups">
            <div className="o-sheet__group">
              <Field label={t(shop ? 'newPerson.label' : 'users.fields.name')} htmlFor={ids.name} error={show(errors.name)}>
                <input id={ids.name} required aria-invalid={!!show(errors.name) || undefined} className="o-field__input" value={name} maxLength={shop ? 60 : 120} disabled={busy} onChange={(e) => setName(e.target.value)} />
              </Field>
              {!shop && (
                <Field label={t('users.fields.phone')} htmlFor={ids.phone} error={show(errors.phone)}>
                  <input id={ids.phone} required aria-invalid={!!show(errors.phone) || undefined} className="o-field__input" type="tel" dir="ltr" inputMode="tel" placeholder={t('newPerson.phonePlaceholder')} value={phone} disabled={busy} onChange={(e) => setPhone(e.target.value)} />
                </Field>
              )}
              <Field label={t('users.fields.role')} htmlFor={ids.role} error={show(errors.role)}>
                <select id={ids.role} required aria-invalid={!!show(errors.role) || undefined} className="o-field__input" value={roleId} disabled={busy || roles.isPending} onChange={(e) => setRoleId(e.target.value)}>
                  <option value="">{t('newPerson.rolePlaceholder')}</option>
                  {choices.map((r) => (
                    <option key={r.id} value={r.id}>
                      {roleLabel(r.name)}
                    </option>
                  ))}
                </select>
                {company.data && !company.data.isOwner && <p className="o-settings__desc">{t('roleChoiceHelp')}</p>}
              </Field>
            </div>
            {!shop && (
              <div className="o-sheet__group">
                <FacePicker
                  label={t('newPerson.faceOptional')}
                  file={face}
                  disabled={busy}
                  onChange={(f) => {
                    setFace(f);
                    setFileId(crypto.randomUUID());
                    uploaded.current = null;
                  }}
                />
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
