import { Link, useLocation } from 'react-router';
import { usePlan } from '../../../plan/context';
import { useLabel, usePermissions } from '../../../shell/context';

export function SetupPanel() {
  const label = useLabel();
  const plan = usePlan();
  const rights = usePermissions();
  const here = useLocation();
  const allowed = plan?.isOwner && plan.access === 'full' && rights.has('periods.close');
  return <section className="o-setup-panel">
    <h2>{label('compta:setupBooks')}</h2>
    <ol><li>{label('compta:setupStart')}</li><li>{label('compta:setupBalances')}</li></ol>
    {allowed ? <Link className="o-btn o-btn--primary" to="/a/comptabilite/cloture-periode"
      state={{ report: here.pathname + here.search }}>{label('compta:setupBooks')}</Link> : <p>{label('compta:setupWho')}</p>}
  </section>;
}
