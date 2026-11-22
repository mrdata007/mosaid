import type { ReactNode } from 'react';
import { AuthLanguageToggle } from '../i18n/LanguageSwitch';
import { AuthCardFrame } from './AuthCardFrame';

export { AuthError } from './AuthCardFrame';

export function AuthCard({ title, children, languageSwitch = true }: { title: string; children?: ReactNode; languageSwitch?: boolean }) {
  return <AuthCardFrame title={title} languageSwitch={languageSwitch ? <AuthLanguageToggle /> : undefined}>{children}</AuthCardFrame>;
}
