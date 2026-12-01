import type { ReactNode } from 'react';
import { AuthLanguageToggle } from '../i18n/LanguageSwitch';
import { AuthCardFrame } from './AuthCardFrame';

export { AuthError } from './AuthCardFrame';

export function AuthCard({ title, children, languageSwitch = true, aside }: { title: string; children?: ReactNode; languageSwitch?: boolean; aside?: ReactNode }) {
  return (
    <AuthCardFrame title={title} languageSwitch={languageSwitch ? <AuthLanguageToggle /> : undefined} aside={aside}>
      {children}
    </AuthCardFrame>
  );
}
