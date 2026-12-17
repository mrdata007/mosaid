import { crmTeamsList, crmTeamsSave } from '@erp/contract';
import { registerOp } from '../op-registry.js';
import { idOf } from '../rows.js';

const guard = { allOf: ['crm.configure', 'crm.view_all', 'users.manage'] } as const;

export const CRM_TEAMS_ENTRIES = [
  registerOp(crmTeamsList, {
    guard,
    sql: 'SELECT app.crm_teams_list() AS result',
    params: () => [],
    map: (rows) => rows[0]?.result as never,
  }),
  registerOp(crmTeamsSave, {
    guard,
    sql: 'SELECT app.crm_team_save($1, $2, $3, $4::jsonb)::text AS id',
    params: (i) => [i.clientEventId, i.target.id, i.target.revision, JSON.stringify(i.team)],
    map: idOf,
  }),
] as const;
