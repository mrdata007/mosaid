// Our own file picker (G2, 2026-12-01): the browser's "Choose File / No file chosen" follows the Windows language,
// so English text showed on French and Arabic screens. The real <input type="file"> stays (the field's label names
// it, the keyboard reaches it, tests and the phone camera use it) but is drawn invisible; beside it, a button in
// the app's style and the chosen file's name, in French or Arabic.
import { useImperativeHandle, useRef, useState, type ChangeEvent, type Ref } from 'react';
import { useTranslation } from 'react-i18next';
import './file-picker.css';

export function FilePicker({
  id,
  accept,
  capture,
  disabled,
  invalid,
  required,
  fileName,
  onChange,
  inputRef,
  buttonLabel,
}: {
  id: string;
  accept?: string | undefined;
  capture?: 'user' | 'environment' | undefined;
  disabled?: boolean | undefined;
  invalid?: boolean | undefined;
  required?: boolean | undefined;
  /** The name to show: given -> shown as is (null -> "no file"); left out -> the last file picked here. */
  fileName?: string | null | undefined;
  onChange: (e: ChangeEvent<HTMLInputElement>) => void;
  inputRef?: Ref<HTMLInputElement> | undefined;
  /** Another word on the button ("Choisir une photo"); default "Choisir un fichier". */
  buttonLabel?: string | undefined;
}) {
  const { t } = useTranslation('views');
  const own = useRef<HTMLInputElement | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const name = fileName === undefined ? picked : fileName;
  // the caller's ref reaches the real input (to empty it after "Supprimer le logo")
  useImperativeHandle(inputRef, () => own.current as HTMLInputElement, []);
  return (
    <span className="o-file" data-disabled={disabled || undefined}>
      <input
        ref={own}
        id={id}
        className="o-file__input"
        type="file"
        accept={accept}
        capture={capture}
        disabled={disabled}
        aria-invalid={invalid || undefined}
        aria-required={required || undefined}
        aria-describedby={`${id}-name`}
        onChange={(e) => {
          setPicked(e.target.files?.[0]?.name ?? null);
          onChange(e);
        }}
      />
      {/* the visible button: a mouse click opens the real input (the keyboard is already on it) */}
      <button type="button" className="o-btn o-btn--secondary o-file__button" tabIndex={-1} aria-hidden="true" disabled={disabled} onClick={() => own.current?.click()}>
        {buttonLabel ?? t('form.chooseFile')}
      </button>
      <span className="o-file__name" id={`${id}-name`} data-empty={name ? undefined : true}>
        {name ? <bdi>{name}</bdi> : t('form.noFile')}
      </span>
    </span>
  );
}
