import type { ReactNode } from 'react';
import { AuthLanguageToggle } from '../i18n/LanguageSwitch';
import { AuthCardFrame } from './AuthCardFrame';

export { AuthError } from './AuthCardFrame';

export function AuthCard({ title, children }: { title: string; children?: ReactNode }) {
  return <AuthCardFrame title={title} languageSwitch={<AuthLanguageToggle />}>{children}</AuthCardFrame>;
}
