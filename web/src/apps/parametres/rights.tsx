// Tab "Droits d'accès" of a person (P-12 shows the access-rights selects there): the ticks of the person's role,
// read only (roles are edited on the role itself, by the owner). A role the caller may not give is not in his
// roles.assignable: then the tab says so instead of guessing.
import { useTranslation } from 'react-i18next';
import { Empty, ErrorState, Loading } from '../../views/states/states';
import { roleLabel, type Person } from './logic';
import { PermissionGrid, useRoles } from './roles';

export function PersonRights({ rec }: { rec: Person }) {
  const { t } = useTranslation('parametres');
  const roles = useRoles();
  if (roles.isPending) return <Loading rows={3} />;
  if (roles.error) return <ErrorState error={roles.error} onRetry={roles.refetch} />;
  const role = roles.data?.find((r) => r.id === rec.roleId);
  if (!role) return <Empty help={t('users.rightsHidden', { role: roleLabel(rec.roleName) })} />;
  return (
    <>
      <p className="o-settings__desc">{t('users.rightsOf', { role: roleLabel(role.name) })}</p>
      <PermissionGrid rec={{ ...role, editable: false }} />
    </>
  );
}
