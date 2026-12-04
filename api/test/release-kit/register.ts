import type { Db } from '../../../db/src/db.js';

export interface ConvertedHunt { companyId: string; leadId: string; email: string; name: string }

// The operator marks only the company just created by this kit's public lead and admin conversion.
// The existing test-company guards then apply to connectors, delivery and ledger activation.
export async function registerHunt(db: Pick<Db, 'query'>, { companyId, leadId, email, name }: ConvertedHunt) {
  const run = /^hunt-([0-9a-f]{8})-[0-9a-f-]{27}@example\.test$/.exec(email);
  if (!run || !name.startsWith('R4 ') || !name.includes(' ' + run[1] + ' (test ')) throw new Error('Invalid synthetic hunt identity');
  const registered = await db.query(`WITH fresh AS (
    UPDATE public.companies c SET ai_connectors_allowed=false, voice_chat=false, voice_names=false, voice_listening=false
    FROM public.demo_requests d
    WHERE d.id=$1 AND d.status='converted' AND d.company_id=c.id AND c.id=$2
      AND c.name=$3 AND d.company_name=c.name AND d.email=$4 RETURNING c.id
  ) INSERT INTO app.test_companies(company_id, origin) SELECT id, 'seed' FROM fresh RETURNING company_id`,
    [leadId, companyId, name, email]);
  if (registered.length !== 1) throw new Error('Converted demo and synthetic company did not match on the target database');
}
