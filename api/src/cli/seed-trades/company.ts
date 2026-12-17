import type { Db } from '../../../../db/src/db.js';
import { contact, type Trade } from './profiles.js';

export async function id(db: Db, sql: string, params: unknown[] = []): Promise<string> {
  const [row] = await db.query<{ id: string }>(sql, params);
  if (!row?.id) throw new Error('The seed operation did not return an ID');
  return row.id;
}

export async function bootstrap(db: Db, trade: Trade, base: string, name: string) {
  // Serialize competing seed runs for this name without holding up another company's writes.
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended(lower($1), 550))", [name]);
  const existing = await db.query(
    'SELECT 1 FROM public.companies WHERE lower(btrim(name)) IN (lower($1), lower($2)) LIMIT 1', [base, name],
  );
  if (existing.length) throw new Error(`Company name already exists: ${name}`);

  // Same staff provisioning boundary as create-company and clone-company. Only bootstrap
  // metadata is written as the migration login. All business records use the app_user role.
  // 0727: every trade company is a SARL that charges VAT, so it values its stock without the recoverable VAT
  // ('ht', the default since 0727; said here so a later default change cannot move the seeded numbers).
  const companyId = await id(db, `INSERT INTO public.companies
    (name, voice_names, voice_listening, voice_chat, ai_connectors_allowed, cost_basis)
    VALUES ($1, false, false, false, false, 'ht') RETURNING id`, [name]);
  await db.query("INSERT INTO app.test_companies(company_id, origin) VALUES ($1, 'seed')", [companyId]);
  await db.query('SELECT app.create_template_roles($1)', [companyId]);
  await db.query('SELECT app.admin_set_ai_budget($1, 0)', [companyId]);
  if (trade === 'construction') {
    await db.query("SELECT app.admin_set_plan_tier($1, 'marches', 'Chantiers et marchés de démonstration')", [companyId]);
  }

  // Provision a fixed team only in the newly registered company. The login-onboarding
  // functions also issue credentials. These members have no identifier, device or password.
  async function member(displayName: string, template: 'owner' | 'checker' | 'rep') {
    const role = await id(db, `SELECT r.id FROM public.company_roles r
      JOIN app.test_companies t USING (company_id)
      JOIN public.companies c ON c.id = t.company_id JOIN public.plan_tiers p ON p.code = c.plan_tier
      WHERE r.company_id = $1 AND r.template_key = $2 AND r.active
        AND (p.max_logins IS NULL OR app._plan_active_logins(c.id) < p.max_logins)`,
      [companyId, template]);
    const user = await id(db, 'INSERT INTO public.users(display_name) VALUES ($1) RETURNING id', [displayName]);
    await db.query('INSERT INTO public.memberships(company_id, user_id, role_id) VALUES ($1, $2, $3)', [companyId, user, role]);
    return user;
  }
  const owner = await member('Salma El Mansouri (test)', 'owner');
  const checker = await member('Idriss Talbi (test)', 'checker');
  const reps: string[] = [];
  if (trade === 'wholesaler') {
    reps.push(await member('Imane Berrada (test)', 'rep'), await member('Anas Tazi (test)', 'rep'));
  }

  await db.exec('SET LOCAL ROLE app_user');
  // 1320 (PIN reduction): the seed is the operator's own tool on the migration login (no session, no device), so the
  // database PIN gates let its opening items and payments through (app._pin_operator; never possible for the API's login).
  await db.query(`SELECT set_config('app.company_id', $1, true), set_config('app.user_id', $2, true),
    set_config('app.device_id', '', true), set_config('app.pin_operator', 'on', true)`, [companyId, owner]);
  await db.query("SELECT app.mail_settings_set('{\"masterOn\":false,\"c1On\":false,\"c2On\":false,\"c3On\":false,\"i1On\":false,\"m1On\":false,\"m2On\":false,\"instrumentsOn\":false}')");
  await db.query('SELECT app.set_construction_pack($1)', [trade === 'construction']);
  await db.query('SELECT app.set_company_prices_include_vat($1)', [trade === 'shop']);
  const details = contact(trade, 0);
  await db.query('SELECT app.company_set_legal_details($1::jsonb)', [JSON.stringify({
    ...details, legal_name: name, legal_form: 'SARL', capital_centimes: 10_000_000,
    trade_register: '000001', trade_register_city: details.city, professional_tax: '00000001', cnss_number: '0000001',
  })]);
  return { companyId, owner, checker, reps };
}

export type Team = Awaited<ReturnType<typeof bootstrap>>;

export async function approve(db: Db, team: Team, checks: string[]) {
  await db.query("SELECT set_config('app.user_id', $1, true)", [team.checker]);
  await db.query('SELECT app.decide_text_check(check_id, true) FROM unnest($1::uuid[]) AS check_id', [checks]);
  await db.query("SELECT set_config('app.user_id', $1, true)", [team.owner]);
}
