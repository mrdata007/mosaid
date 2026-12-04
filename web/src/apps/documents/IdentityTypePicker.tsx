import { DRIVE_IDENTITY_TYPES } from '@erp/contract';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Dialog } from '../../views/dialog/Dialog';

export type IdentityType = (typeof DRIVE_IDENTITY_TYPES)[number];

export function IdentityTypePicker({ value, onChange, disabled }: {
  value: IdentityType | '';
  onChange: (value: IdentityType | '') => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation('documents');
  return (
    <label>
      {t('identityType.title')}
      <select className="o-field__input" value={value} required disabled={disabled}
        onChange={(e) => onChange(e.target.value as IdentityType | '')}>
        <option value="">{t('identityType.select')}</option>
        {DRIVE_IDENTITY_TYPES.map((type) => <option key={type} value={type}>{t(`identityType.${type}`)}</option>)}
      </select>
    </label>
  );
}

export function IdentityUploadDialog({ multiple, onFiles, onClose }: {
  multiple?: boolean;
  onFiles: (files: FileList, type: IdentityType) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation('documents');
  const [type, setType] = useState<IdentityType | ''>('');
  const input = useRef<HTMLInputElement>(null);
  return (
    <Dialog title={t('identityType.upload')} onClose={onClose} buttons={[
      { label: t('upload.button'), primary: true, disabled: !type, onClick: () => input.current?.click() },
    ]}>
      <IdentityTypePicker value={type} onChange={setType} />
      <input ref={input} type="file" multiple={multiple} hidden disabled={!type} aria-label={t('identityType.upload')}
        onChange={(e) => {
          if (type && e.target.files?.length) onFiles(e.target.files, type);
        }} />
    </Dialog>
  );
}
