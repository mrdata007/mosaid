// Small shared pieces of the Pointage screens: a worker's face, the sheet status badge, a refusal line, times.
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Shape, type Status } from '../../mosaid/Shape';
import { photoUrl } from '../ventes/produits.values';
import { initialsOf, tintOf } from './initials';
import type { Refusal } from './logic';

/** The face from /v1/files (an initial when there is none or the server refuses it). */
export function FacePhoto({ path, name, size = 'md' }: { path: string | null; name: string; size?: 'sm' | 'md' | 'lg' }) {
  const [broken, setBroken] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const src = photoUrl(path);
  // the initials are always drawn; the photo covers them only once it has really loaded (never an empty disc)
  return (
    <span className="o-pt-photo" data-size={size} data-tint={tintOf(name)} aria-hidden="true">
      <span className="o-pt-photo__initial">{initialsOf(name)}</span>
      {src && !broken && (
        <img
          src={src}
          alt={''}
          loading="lazy"
          data-loaded={loaded ? 'true' : 'false'}
          onLoad={(e) => (e.currentTarget.naturalWidth > 0 ? setLoaded(true) : setBroken(true))}
          onError={() => setBroken(true)}
        />
      )}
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

export function RefusalLine({ refusal, record }: { refusal: Refusal | null; /** a worker's record, not a day sheet */ record?: boolean }) {
  const { t } = useTranslation('pointage');
  return refusal ? (
    <p className="o-pt-refusal" role="alert">
      {t(record && refusal === 'invalid_transition' ? 'refusal.record_changed' : `refusal.${refusal}`)}
    </p>
  ) : null;
}
