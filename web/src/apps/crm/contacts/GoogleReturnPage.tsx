// /google/retour: Google sends the person back here. The answer leaves the address bar at once (history, screenshots, a copied
// link), goes to the server once, then the list opens.
import '../../../i18n/ns/crm';
import '../../../i18n/ns/views';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { ApiFailure } from '../../../api/errors';
import { refreshAfterWrite } from '../../../api/query';
import { useSession } from '../../../auth/session';
import { Breadcrumbs } from '../../../shell/ActionPage';
import { useLabel } from '../../../shell/context';
import { ControlPanel } from '../../../views/ControlPanel';
import { ErrorState, Loading, useToast } from '../../../views/states/states';
import { ck } from '../logic';
import { CONTACTS_PATH, googleFinish, readReturn } from './google-api';

const KNOWN = ['stale', 'google_failed', 'google_rights_missing', 'google_unavailable'];

export function GoogleReturnPage() {
  const label = useLabel();
  const toast = useToast();
  const { transport } = useSession();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { search, pathname } = useLocation();
  const [back] = useState(() => readReturn(search));
  const [error, setError] = useState<unknown>(null);
  const sent = useRef(false);

  useEffect(() => {
    if (sent.current) return;
    sent.current = true;
    if (search) void navigate(pathname, { replace: true });
    if (back.kind !== 'answer') return;
    googleFinish(transport, { code: back.code, state: back.state }).then(
      async () => {
        await refreshAfterWrite(qc);
        toast.success(label(ck('found.back.ok')));
        void navigate(CONTACTS_PATH, { replace: true });
      },
      (e: unknown) => setError(e ?? new ApiFailure(0, 'google_failed')),
    );
  }, [back, label, navigate, pathname, qc, search, toast, transport]);

  const key = back.kind !== 'answer' ? back.kind : error instanceof ApiFailure && KNOWN.includes(error.code) ? error.code : null;
  return (
    <div className="o-view">
      <ControlPanel start={<Breadcrumbs crumbs={[{ label: label(ck('found.back.title')) }]} />} />
      <div className="o-content" aria-busy={!key && !error}>
        {!key && !error ? (
          <>
            <p>{label(ck('found.back.working'))}</p>
            <Loading rows={2} />
          </>
        ) : (
          <>
            <ErrorState error={error} shape="warn" message={key ? label(ck(`found.back.${key}`)) : undefined} />
            <p className="o-state__actions">
              <Link className="o-btn o-btn--primary" to={CONTACTS_PATH} replace>{label(ck('found.back.list'))}</Link>
            </p>
          </>
        )}
      </div>
    </div>
  );
}
