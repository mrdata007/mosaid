import type { AppDef } from '../apps/registry';
import symbols from '../assets/app-symbols.svg?no-inline';
import { AppGlyph } from '../views/icons-shell';
import { showStubs } from '../views/replica';
import { appIconUrl } from './app-icons';

/** The navigation rail, search and grid share one symbol per app. The visible caption names it. */
export function AppIcon({ app, className }: { app: AppDef; className?: string }) {
  if (!showStubs()) return (
    <svg className={`design-app-icon ${className ?? ''}`} viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      <use href={`${symbols}#${app.id}`} />
    </svg>
  );
  const url = appIconUrl(app.id);
  return url ? <img className={className ? `o-app__img ${className}` : 'o-app__img'} src={url} alt={''} draggable={false} /> : <AppGlyph icon={app.icon} className={className} />;
}
