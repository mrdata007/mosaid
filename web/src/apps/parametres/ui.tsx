// Small building blocks of the hand-made pages of Paramètres and Employés (new person, new employee, the
// general settings page): the Odoo form sheet look (o-sheet / o-field classes of the form engine), a face upload,
// and the photo upload itself. A face photo is sent as raw bytes (POST /v1/files?id=<uuid>&kind=face; the id
// is made once per page, so a retry with the same file is the same upload) and becomes "file:<id>".
import { FILE_MAX_BYTES, FileUploadAnswer, filePath } from '@erp/contract';
import { useId, useState, type ReactNode } from 'react';
import { request } from '../../api/client';
import type { Transport } from '../../api/transport';
import { FilePicker } from '../../views/form/FilePicker';

/** One label + control row, as the form engine draws its fields. */
export function Field({ label, children, error, htmlFor }: { label: string; children: ReactNode; error?: string | null; htmlFor: string }) {
  return (
    <div className="o-field">
      <label className="o-field__label" htmlFor={htmlFor}>
        {label}
      </label>
      <div className="o-field__value">
        {children}
        {error && (
          <div className="o-field__error" role="alert">
            {error}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * The face photo kind on the file route (0106): readable only by the person, employees.view / users.manage and
 * the company's active shop / site phone account (the server's rule), never encrypted, images only.
 */
export const FACE_FILE_KIND = 'face';

/** Uploads a face photo and answers its photo path ("file:<id>"). Too big -> Error('too_large'), no file route -> Error('unsupported') (nothing sent). */
export async function uploadFace(transport: Transport, fileId: string, file: File): Promise<string> {
  if (file.size > FILE_MAX_BYTES) throw new Error('too_large');
  const upload = transport.upload?.bind(transport);
  if (!upload) throw new Error('unsupported');
  const out = await request(() => upload(`/v1/files?id=${fileId}&kind=${FACE_FILE_KIND}`, file), FileUploadAnswer, false);
  return filePath(out.id);
}

/** A file input for a face photo with its preview (the picked file, never somebody else's). */
export function FacePicker({ label, file, onChange, disabled }: { label: string; file: File | null; onChange: (f: File | null) => void; disabled?: boolean }) {
  const id = useId();
  const [url, setUrl] = useState<string | null>(null);
  return (
    <Field label={label} htmlFor={id}>
      <FilePicker
        id={id}
        accept="image/jpeg,image/png,image/webp"
        disabled={disabled}
        fileName={file?.name ?? null}
        onChange={(e) => {
          const f = e.target.files?.[0] ?? null;
          onChange(f);
          if (url) URL.revokeObjectURL(url);
          setUrl(f && typeof URL.createObjectURL === 'function' ? URL.createObjectURL(f) : null);
        }}
      />
      {file && url && <img className="mo-admin__face-preview" src={url} alt={label} />}
    </Field>
  );
}
