import { DRIVE_IDENTITY_TYPES } from '@erp/contract';
import { useRef, useState } from 'react';
import { Dialog } from '../../views/dialog/Dialog';

export type IdentityType = (typeof DRIVE_IDENTITY_TYPES)[number];
type IdentityLabel = (key: `identityType.${IdentityType | 'title' | 'select' | 'upload'}` | 'upload.button') => string;

export function IdentityTypePicker({ value, onChange, disabled, label }: {
  value: IdentityType | '';
  onChange: (value: IdentityType | '') => void;
  disabled?: boolean;
  label: IdentityLabel;
}) {
  return (
    <label>
      {label('identityType.title')}
      <select className="o-field__input" value={value} required disabled={disabled}
        onChange={(e) => onChange(e.target.value as IdentityType | '')}>
        <option value="">{label('identityType.select')}</option>
        {DRIVE_IDENTITY_TYPES.map((type) => <option key={type} value={type}>{label(`identityType.${type}`)}</option>)}
      </select>
    </label>
  );
}

export function IdentityUploadDialog({ multiple, onFiles, onClose, label }: {
  multiple?: boolean;
  onFiles: (files: FileList, type: IdentityType) => void;
  onClose: () => void;
  label: IdentityLabel;
}) {
  const [type, setType] = useState<IdentityType | ''>('');
  const input = useRef<HTMLInputElement>(null);
  return (
    <Dialog title={label('identityType.upload')} onClose={onClose} buttons={[
      { label: label('upload.button'), primary: true, disabled: !type, onClick: () => input.current?.click() },
    ]}>
      <IdentityTypePicker label={label} value={type} onChange={setType} />
      <input ref={input} type="file" multiple={multiple} hidden disabled={!type} aria-label={label('identityType.upload')}
        onChange={(e) => {
          if (type && e.target.files?.length) onFiles(e.target.files, type);
        }} />
    </Dialog>
  );
}
