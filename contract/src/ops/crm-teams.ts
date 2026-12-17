import { z } from 'zod';
import { defineOp } from '../op.js';
import { Id, IdAnswer } from './common.js';

// CRM rosters group existing salespeople. Membership never grants a permission,
// changes a salesperson or extends visibility of any individual opportunity.
const revision = z.number().int().positive();
const name = z.string().trim().min(1).max(120).regex(/^[^\u0000-\u001f\u007f\ud800-\udfff]*$/u);
const memberIds = z.array(Id).min(1).refine((ids) => new Set(ids.map((id) => id.toLowerCase())).size === ids.length);
const team = z.strictObject({ name, active: z.boolean(), leaderId: Id, memberIds });
const teamRow = team.extend({ id: Id, revision, openCount: z.number().int().nonnegative() });

export const crmTeamsList = defineOp({
  name: 'crm_teams.list',
  input: z.strictObject({}),
  output: z.strictObject({
    teams: z.array(teamRow),
    members: z.array(z.strictObject({ userId: Id, displayName: z.string(), eligible: z.boolean() })),
  }),
});

export const crmTeamsSave = defineOp({
  name: 'crm_teams.save',
  input: z.strictObject({
    clientEventId: Id,
    target: z.union([
      z.strictObject({ id: z.null(), revision: z.null() }),
      z.strictObject({ id: Id, revision }),
    ]),
    team: team.refine((row) => row.memberIds.some((id) => id.toLowerCase() === row.leaderId.toLowerCase())),
  }),
  output: IdAnswer,
});

export const CRM_TEAMS_OPS = [crmTeamsList, crmTeamsSave] as const;
