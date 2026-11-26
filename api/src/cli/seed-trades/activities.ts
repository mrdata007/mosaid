import { randomUUID } from 'node:crypto';
import { PHOTO_PLACEHOLDER_WEB } from '@erp/contract';
import type { Db } from '../../../../db/src/db.js';
import type { Catalog } from './catalog.js';
import { id, type Team } from './company.js';
import { receivePurchase, serviceBill } from './documents.js';
import { cities, type Trade } from './profiles.js';

async function employee(db: Db, name: string, trade: string, hourlyCost: number) {
  const employeeId = await id(db, 'SELECT app.save_employee($1) AS id', [JSON.stringify({
    display_name: name, trade, face_photo_path: 'placeholder:face',
  })]);
  await db.query('SELECT app.set_employee_hourly_cost($1,$2)', [employeeId, hourlyCost]);
  return employeeId;
}

async function projectWork(db: Db, team: Team, trade: 'services' | 'construction', catalog: Catalog, dates: string[]) {
  const construction = trade === 'construction';
  const names = construction ? ['Résidence des Oliviers', 'Centre artisanal', 'Halle de proximité', 'Atelier municipal']
    : ['Étude de structure', 'Diagnostic énergétique', 'Relevé topographique', 'Étude hydraulique'];
  const projects: string[] = [];
  for (const [i, name] of names.entries()) {
    const city = cities[i]!;
    const project = await id(db, 'SELECT app.project_create_once($1,$2,$3,$4) AS id', [randomUUID(),
      `${name} — ${city}`, PHOTO_PLACEHOLDER_WEB, JSON.stringify({ customer_id: catalog.customerIds[i],
        manager_user_id: team.owner, allocated_minutes: 4800 + 1200 * i })]);
    projects.push(project);
    if (construction) {
      await db.query(`SELECT app.create_chantier_once($1, $2, NULL, NULL, $3, 'direct', NULL)`, [randomUUID(), project,
        JSON.stringify({ city, planned_start: dates[i], architect: 'Cabinet fictif Al Qalam' })]);
      await db.query(`SELECT app.draft_site_request_once($1, $2, app.today()+3, 'Approvisionnement du chantier', $3)`,
        [randomUUID(), project, JSON.stringify([{ item_id: catalog.items[i]!.id, unit_id: catalog.unit, qty: 12 + i }])]);
      await db.query('SELECT app.tender_create_once($1,$2)', [randomUUID(), JSON.stringify({
        reference: `TEST-AO-${i + 1}`, object: name, buyer_name: `Groupement fictif ${city}`, nature: 'travaux',
        place: city, project_id: project, estimate_centimes: 8_400_000 + i * 550_000,
      })]);
      await serviceBill(db, team, catalog.supplierIds[i % 2]!, `TEST-ST-${i + 1}`,
        i % 2 === 0 ? 'Sous-traitance du lot électricité' : 'Sous-traitance du lot plomberie', project);
    }
  }
  if (!construction) {
    const engineers = [await employee(db, 'Ghita Amrani', 'Ingénieure études', 9800),
      await employee(db, 'Youssef Bakkali', 'Technicien relevés', 6500)];
    for (const [i, day] of dates.entries()) {
      await db.query('SELECT app.timesheet_log_once($1,$2,$3,NULL,$4,$5,$6)', [randomUUID(), engineers[i % 2],
        projects[i % projects.length], day, 120 + i % 5 * 60, i % 2 ? 'Relevés et métrés' : 'Calculs et rédaction']);
    }
    for (const [i, description] of ['Location de matériel de mesure', 'Analyse géotechnique'].entries()) {
      await serviceBill(db, team, catalog.supplierIds[i]!, `TEST-ETUDE-${i + 1}`, description, projects[i]!);
    }
  }
  return projects;
}

async function workshop(db: Db, catalog: Catalog) {
  const carpenter = await employee(db, 'Mehdi El Fassi', 'Menuisier', 5200);
  const finished = catalog.items[2]!;
  // The product and its steps require a file reference. The company-owned synthetic silhouette
  // is the app's built-in placeholder and can be served without adding a photo to server storage.
  const [card] = await db.query<{ face_photo_path: string }>('SELECT face_photo_path FROM app.employee_cards() WHERE id=$1', [carpenter]);
  const photo = card!.face_photo_path;
  const [recipe] = await db.query<{ product_id: string; step_ids: string[] }>(
    'SELECT * FROM app.save_product_with_steps_once($1,$2,$3)', [randomUUID(),
      JSON.stringify({ name: finished.name, stock_item_id: finished.id, photo_path: photo }),
      JSON.stringify(['Découpe', 'Assemblage', 'Finition'].map(name => ({ name, photo_path: photo })))]);
  const run = await id(db, 'SELECT app.create_production_run_once($1,$2,5,NULL) AS id', [randomUUID(), recipe!.product_id]);
  for (const [i, material] of catalog.items.slice(0, 2).entries()) {
    const usage = await id(db, `SELECT app.propose_material_usage($1,$2,$3,$4,$5,'used','tap_count',$6) AS id`,
      [randomUUID(), run, material.id, catalog.unit, i === 0 ? 10 : 1, carpenter]);
    await db.query('SELECT app.confirm_material_usage($1)', [usage]);
  }
  for (const [i, step] of recipe!.step_ids.entries()) {
    const minutesAgo = (3 - i) * 50;
    await db.query(`SELECT app.record_step_event($1,$2,$3,$4,'start',now()-make_interval(mins=>$5))`,
      [randomUUID(), run, step, carpenter, minutesAgo]);
    await db.query(`SELECT app.finish_step_done($1,$2,$3,$4,now()-make_interval(mins=>$5))`,
      [randomUUID(), run, step, carpenter, minutesAgo - 40]);
  }
  await db.query('SELECT app.close_production_run($1,5,NULL,NULL)', [run]);
  await db.query('SELECT app.create_production_run_once($1,$2,3,NULL)', [randomUUID(), recipe!.product_id]);
}

export async function seedActivities(db: Db, team: Team, trade: Trade, catalog: Catalog, dates: string[]) {
  const projects = trade === 'construction' || trade === 'services' ? await projectWork(db, team, trade, catalog, dates) : [];
  if (trade === 'services') return { projects, sellable: [] };
  const purchased = trade === 'workshop' ? catalog.items.slice(0, 2) : catalog.items.slice(0, 24);
  for (const sequence of [1, 2]) {
    // Construction buys goods from material suppliers. The two subcontractors bill their work by project.
    const supplierIndex = trade === 'construction' ? sequence + 1 : sequence - 1;
    await receivePurchase(db, team, catalog, catalog.supplierIds[supplierIndex]!, purchased, sequence);
  }
  if (trade === 'workshop') {
    await workshop(db, catalog);
    return { projects, sellable: [catalog.items[2]!] };
  }
  return { projects, sellable: purchased };
}
