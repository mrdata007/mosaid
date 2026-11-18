// Small shared pieces of the Pointage screens: a worker's face, the sheet status badge, a refusal line, times.
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Shape, type Status } from '../../mosaid/Shape';
import { photoUrl } from '../ventes/produits.values';
import type { Refusal } from './logic';

/** The face from /v1/files (an initial when there is none or the server refuses it). */
export function FacePhoto({ path, name, size = 'md' }: { path: string | null; name: string; size?: 'sm' | 'md' | 'lg' }) {
  const [broken, setBroken] = useState(false);
  const src = photoUrl(path);
  return (
    <span className="o-pt-photo" data-size={size} aria-hidden="true">
      {src && !broken ? <img src={src} alt={''} loading="lazy" onError={() => setBroken(true)} /> : <span className="o-pt-photo__initial">{name.trim().charAt(0).toUpperCase()}</span>}
    </span>
  );
}

const SHEET_TONE: Record<string, { tone: string; s: Status }> = {
  brouillon: { tone: 'primary', s: 'draft' },
  signe: { tone: 'info', s: 'info' },
  valide: { tone: 'success', s: 'ok' },
  rejete: { tone: 'danger', s: 'danger' },
};

export function SheetBadge({ status }: { status: 'brouillon' | 'signe' | 'valide' | 'rejete' | null }) {
  const { t } = useTranslation('pointage');
  const key = status ?? 'none';
  const look = status ? SHEET_TONE[status]! : { tone: 'primary', s: 'draft' as Status };
  return (
    <span className="o-badge o-pt-badge" data-tone={look.tone} data-status={key}>
      <Shape s={look.s} />
      {t(`status.${key}`)}
    </span>
  );
}

export function RefusalLine({ refusal }: { refusal: Refusal | null }) {
  const { t } = useTranslation('pointage');
  return refusal ? (
    <p className="o-pt-refusal" role="alert">
      {t(`refusal.${refusal}`)}
    </p>
  ) : null;
}

const timeFmt = new Intl.DateTimeFormat('fr-MA', { hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Casablanca' });
const dateTimeFmt = new Intl.DateTimeFormat('fr-MA', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Casablanca' });

/** "10:00" (Casablanca). */
export const formatTime = (iso: string) => timeFmt.format(new Date(iso));
/** "18/11 10:00" (Casablanca). */
export const formatDayTime = (iso: string) => dateTimeFmt.format(new Date(iso));
