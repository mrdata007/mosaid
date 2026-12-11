// Second part of the volume: projects, tasks, timesheets, chantiers, material requests, runs, calculations, tenders.
// Real ops only (as the owner / the roles that hold the right), so every row passes the real rules.
import { randomUUID as uid } from 'node:crypto';
import type { Ctx, Seeded } from './seed.js';

const pad = (n: number, w = 2) => String(n).padStart(w, '0');
const daysFromNow = (d: number) => {
  const x = new Date(Date.now() + d * 86_400_000);
  return `${x.getUTCFullYear()}-${pad(x.getUTCMonth() + 1)}-${pad(x.getUTCDate())}`;
};
/** Casablanca wall clock 'YYYY-MM-DDTHH:MM', n days ahead. */
const localAt = (d: number, hh = 10) => `${daysFromNow(d)}T${pad(hh)}:00`;

export interface Seeded2 {
  projects: { id: string; name: string; status: string }[];
  tasks: string[];
  chantiers: { id: string; name: string; mode: string }[];
  requests: string[];
  runs: { id: string; productId: string; state: string }[];
  calcs: { id: string; title: string; template: string }[];
  tenders: { id: string; reference: string; stage: string }[];
  rates: string[];
}

const PROJECT_NAMES = [
  'Cuisine villa Anfa', 'Menuiserie résidence Les Jardins', 'Aménagement bureaux Technopark', 'Villa Bouskoura gros œuvre', 'Hôtel Médina rénovation',
  'Résidence Al Amal lot 3', 'Boutique Maarif agencement', 'École Ennahda extension', 'Clinique Ain Diab cloisons', 'Villa Palmeraie finitions',
  'Immeuble Hay Riad R+4', 'Restaurant Corniche mobilier sur mesure',
];

export async function seedWork(c: Ctx, base: Seeded): Promise<Seeded2> {
  const o = 'owner' as const;
  const out: Seeded2 = { projects: [], tasks: [], chantiers: [], requests: [], runs: [], calcs: [], tenders: [], rates: [] };

  // ---- projects in every state (brouillon, accepté, clôturé, annulé), some with a customer, tags
  const tag = (await c.op<{ id: string }>(o, 'project_tags.save', { name: 'Prioritaire', color: 1 }).catch(() => ({ id: '' }))).id;
  for (const [i, name] of PROJECT_NAMES.entries()) {
    const id = (
      await c.op<{ id: string }>(o, 'projects.create', {
        clientEventId: uid(),
        name,
        customerId: base.customers[(i * 3) % base.customers.length],
        description: `Projet ${i + 1} : ${name}`,
        ...(tag && i % 4 === 0 ? { tagIds: [tag] } : {}),
      })
    ).id;
    let status = 'draft';
    if (i >= 3 && i < 9) {
      await c.op(o, 'projects.accept', { projectId: id, salePriceCentimes: 1_234_567_89 - i * 1_000_000, saleVatCentimes: Math.round((1_234_567_89 - i * 1_000_000) / 6) });
      status = 'accepted';
    }
    out.projects.push({ id, name, status });
  }
  // a closed and a cancelled project, so the lists hold every state
  await c.op(o, 'projects.close', { projectId: out.projects[8]!.id });
  out.projects[8]!.status = 'closed';
  await c.op(o, 'projects.cancel', { projectId: out.projects[9]!.id, reason: 'Client a renoncé au projet' });
  out.projects[9]!.status = 'cancelled';

  // ---- tasks (board stages exist per project) and timesheet lines
  for (const p of out.projects.slice(3, 8)) {
    const stages = await c.op<{ id: string; name: string }[]>(o, 'task_stages.list', { projectId: p.id });
    for (let k = 0; k < 6; k++) {
      const tid = (await c.op<{ id: string }>(o, 'tasks.create', { clientEventId: uid(), projectId: p.id, title: `${['Relevé', 'Découpe', 'Pose', 'Finition', 'Réception', 'Contrôle'][k]} — ${p.name}`, stageId: stages[k % stages.length]?.id ?? null })).id;
      out.tasks.push(tid);
    }
  }
  const owner = base.employees[0]!;
  for (let k = 0; k < 8; k++) {
    await c.op(o, 'timesheets.log', {
      clientEventId: uid(),
      employeeId: base.employees[1 + (k % 4)]!.id,
      projectId: out.projects[3 + (k % 3)]!.id,
      workDate: daysFromNow(-k - 1),
      minutes: 90 + k * 30,
      note: `Heures atelier ${k + 1}`,
    });
  }
  void owner;

  // ---- chantiers: 4 sites, one per mode / state, with members and lots
  const modes: [string, 'direct' | 'suivi'][] = [['Villa Tiznit', 'direct'], ['Immeuble Agadir R+3', 'suivi'], ['Résidence Les Oliviers Marrakech', 'direct'], ['Lotissement Souss Massa — phase 2', 'suivi']];
  for (const [name, mode] of modes) {
    const id = (await c.op<{ id: string }>(o, 'chantiers.create', { clientEventId: uid(), name, siteMode: mode, details: { city: 'Agadir', address: '12 Avenue Hassan II', architect: 'Cabinet Nour' } })).id;
    await c.op(o, 'chantiers.set_members', { projectId: id, members: [{ userId: c.company.userIds.chef_chantier, role: 'chef' }, { userId: c.company.userIds.magasin, role: 'magasinier' }] });
    out.chantiers.push({ id, name, mode });
  }
  // an opening stock at the first site's store is not needed; material requests from the chief
  const chef = 'chef_chantier' as const;
  const mat = base.items.filter((i) => i.kind === 'stock');
  for (const [k, ch] of out.chantiers.slice(0, 3).entries()) {
    for (let r = 0; r < 3; r++) {
      const id = (
        await c.op<{ id: string }>(chef, 'site_requests.draft', {
          clientEventId: uid(),
          projectId: ch.id,
          neededOn: daysFromNow(3 + r),
          note: `Demande ${k + 1}.${r + 1}`,
          lines: [
            { itemId: mat[r]!.id, qty: 5 + r, unitId: base.units[mat[r]!.unit] ?? null, text: '', photoPath: null },
            { itemId: null, text: 'ciment 50 kg', qty: 10, unitId: null, photoPath: null },
          ],
        })
      ).id;
      out.requests.push(id);
    }
  }

  // ---- runs: some open, one with a project, one cancelled
  for (const [k, p] of base.products.slice(0, 5).entries()) {
    const id = (await c.op<{ id: string }>('production', 'runs.create', { clientEventId: uid(), productId: p.id, quantity: 3 + k, projectId: k % 2 ? out.projects[3 + (k % 3)]!.id : null })).id;
    out.runs.push({ id, productId: p.id, state: 'open' });
  }
  await c.op('production', 'runs.cancel', { runId: out.runs[4]!.id, reason: 'Commande annulée par le client' }).catch(() => undefined);
  out.runs[4]!.state = 'cancelled';

  // ---- Calculateur: the company's rates, then 8 calculations
  for (const [key, kind, fr, ar, unit, amount] of [
    ['matiere_u', 'material', 'Matière (unité)', 'مادة (وحدة)', 'u', 4500],
    ['usinage_h', 'labour', 'Usinage', 'تصنيع', 'h', 6500],
    ['finition_h', 'labour', 'Finition', 'تشطيب', 'h', 6000],
    ['machine_h', 'machine', 'Machine', 'آلة', 'h', 9000],
  ] as const) out.rates.push((await c.op<{ id: string }>(o, 'calc_rates.save', { key, kind, labelFr: fr, labelAr: ar, unit, amountCentimes: amount })).id);
  const calcSpecs: [string, string, number][] = [
    ['atelier_fabrication', 'Table chêne 180 — lot de 6', 6],
    ['atelier_fabrication', 'Armoires chambre — résidence', 4],
    ['atelier_fabrication', 'Portes intérieures 12 pièces', 12],
    ['libre', 'Pose carrelage villa', 1],
    ['libre', 'Peinture façade immeuble', 1],
    ['btp_gros_oeuvre', 'Bordereau gros œuvre école', 1],
    ['services', 'Contrat entretien annuel', 1],
    ['atelier_fabrication', 'Cuisine équipée 3 m', 1],
  ];
  for (const [i, [tpl, title, qty]] of calcSpecs.entries()) {
    const id = (await c.op<{ id: string }>(o, 'calc.create', { clientEventId: uid(), templateKey: tpl, title, customerId: base.customers[i % 5]! })).id;
    let e = await c.op<any>(o, 'calc.get', { id });
    if (tpl === 'atelier_fabrication') {
      const lines = e.lines.map((l: any) => ({
        id: l.id, sectionId: l.sectionId, position: l.position, kind: l.kind, costCategory: l.costCategory, label: l.label, unit: l.unit, itemId: l.itemId,
        libraryRowId: l.libraryRowId, rateId: l.rateId, inputs: Object.fromEntries(Object.keys(l.inputs).map((k) => [k, l.kind === 'labour' ? '3' : '2'])),
        qtyTyped: l.qtyTyped, qtyFormula: l.qtyFormula, wasteBp: l.wasteBp, step: l.step, publishes: l.publishes, publishesBasis: l.publishesBasis, percentBase: l.percentBase,
      }));
      const r = await c.op<{ revision: number }>(o, 'calc.save', { id, revision: e.revision, patch: { variables: [{ key: 'quantite', value: String(qty) }], lines: { upsert: lines, remove: [] } } });
      e = await c.op<any>(o, 'calc.get', { id });
      void r;
      await c.op(o, 'calc.apply_rates', { id, revision: e.revision });
      e = await c.op<any>(o, 'calc.get', { id });
      await c.op(o, 'calc.price_set', { id, revision: e.revision, rateBp: 2500 });
    }
    out.calcs.push({ id, title, template: tpl });
  }

  // ---- tenders: 3 spotted, 1 in study, 2 in preparation with a lot and a bordereau
  const refs = ['AO 18/2026', 'AO 22/2026', 'AO 25/2026', 'AO 31/2026', 'AO 40/2026/CR', 'BC 07/2026'];
  const buyers = ['Commune urbaine de Casablanca', 'Conseil régional de Marrakech-Safi', 'Office national de l’électricité et de l’eau potable', 'Université Hassan II — faculté de médecine et de pharmacie', 'Province de Tétouan', 'Agence urbaine de Rabat-Salé'];
  for (const [i, ref] of refs.entries()) {
    const id = (
      await c.op<{ id: string }>('ventes', 'tenders.create', {
        clientEventId: uid(),
        reference: ref,
        buyerName: buyers[i]!,
        object: `Travaux d'aménagement et de réfection — lot ${i + 1} — ${['voirie', 'bâtiment', 'électricité', 'plomberie', 'menuiserie', 'peinture'][i]}`,
        nature: i === 5 ? 'fournitures' : 'travaux',
        procedure: 'aoo',
        submissionDeadline: localAt(10 + i * 3),
        openingAt: localAt(11 + i * 3, 11),
        estimateCentimes: 1_234_567_89 + i * 50_000_00,
        cautionCentimes: 18_500_00 + i * 1_000_00,
      })
    ).id;
    out.tenders.push({ id, reference: ref, stage: 'repere' });
  }
  return out;
}
