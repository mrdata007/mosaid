// French (and Arabic) label of a journal action code (`company.set_module` -> « Module activé ou désactivé »).
// The catalogue key is `auditAction.<family>.<name>`; a code nobody labelled yet shows as readable words, never the raw key.
import { useTranslation } from 'react-i18next';

type Tr = (key: string, options?: Record<string, unknown>) => string;

/** « company.set_module » -> « Company set module » (the fallback for a code without a label). */
export function humanizeAction(code: string): string {
  const words = code.replace(/[._]+/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function useActionLabel(): (code: string) => string {
  const { t, i18n } = useTranslation('admin');
  return (code: string) => {
    const key = `auditAction.${code}`;
    return i18n.exists(key, { ns: 'admin' }) ? (t as unknown as Tr)(key) : humanizeAction(code);
  };
}
