import { useAction } from '../../shell/ActionPage';
import { useLabel } from '../../shell/context';
import { StatusTabs } from '../../views/StatusTabs';
import { showStubs } from '../../views/replica';

export function PaperFilters() {
  const label = useLabel();
  const a = useAction();
  if (showStubs()) return null;
  return <StatusTabs def={a.action.list!.search} label={label('documents:library.filter')} tabs={[
    { id: 'all', label: label('documents:library.papers'), filters: [] },
    { id: 'expiring', label: label('documents:filters.expiring'), filters: ['expiring'] },
    { id: 'expired', label: label('documents:filters.expired'), filters: ['expired'] },
  ]} />;
}
