// Realistic volume for the production-group function test. Written through the real ops (as the owner and other roles)
// wherever an op exists, and straight SQL (as the migration login, like db/src/seed.ts) for the bulk rows no op makes
// (approved partners, employees with an hourly cost). Invented data only.
import type { Role, SeededCatalog, SeededCompany, SeededPartners } from '../../../db/src/seed.js';
import type { TestDb } from '../../../db/src/testing.js';

export interface Ctx {
  t: TestDb;
  company: SeededCompany;
  partners: SeededPartners;
  catalog: SeededCatalog;
  op: <T = unknown>(role: Role, name: string, input?: object) => Promise<T>;
  raw: (role: Role, name: string, input?: object) => Promise<{ status: number; body: { data?: unknown; code?: string } }>;
  /** SQL as the migration login (test setup only). */
  sql: <T = Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<T[]>;
}

const LONG_CUSTOMER =
  'Société Marocaine de Travaux Publics, de Génie Civil et de Promotion Immobilière de la Région de Casablanca-Settat et Environs';
const CITIES = ['Casablanca', 'Rabat', 'Marrakech', 'Tanger', 'Fès', 'Agadir', 'Kénitra', 'Tétouan', 'Oujda', 'Meknès'];
const SURNAMES = ['Alaoui', 'Bennani', 'Chraibi', 'Douiri', 'El Fassi', 'Ghazi', 'Hajji', 'Idrissi', 'Jabri', 'Kabbaj', 'Lahlou', 'Mernissi'];
const TRADES = ['Menuiserie', 'Bâtiment', 'Électricité', 'Plomberie', 'Peinture', 'Aluminium', 'Marbre', 'Import-Export'];

const pad = (n: number, w: number) => String(n).padStart(w, '0');
/** A 15-digit test ICE that passes the app's check when it has one (digits only; the app only warns on a bad one). */
const ice = (n: number) => `00${pad(n, 13)}`;

export interface Seeded {
  customers: string[];
  suppliers: string[];
  items: { id: string; code: string; name: string; unit: string; kind: 'stock' | 'service' | 'made'; cost: number }[];
  units: Record<string, string>;
  warehouse2: string;
  employees: { id: string; name: string; hourly: number }[];
  products: { id: string; name: string; steps: string[]; stockItemId: string | null }[];
  longCustomer: string;
}

export async function seedVolume(c: Ctx): Promise<Seeded> {
  const { t, company, catalog } = c;
  const companyId = company.companyId;
  const owner = company.userIds.owner;
  const checker = company.userIds.checker;

  // ---- 45 customers and 45 suppliers, legal details approved by the checker (as seedPartners does), some very long
  const customers: string[] = [];
  const suppliers: string[] = [];
  await t.asAdmin(async (q) => {
    const partner = async (table: 'customers' | 'suppliers', i: number): Promise<string> => {
      const long = i % 11 === 0;
      const name = long ? `${LONG_CUSTOMER} ${i}` : `${i % 2 ? 'Ets' : 'Sté'} ${SURNAMES[i % SURNAMES.length]} ${TRADES[i % TRADES.length]} ${i}`;
      const rows = await q<{ id: string }>(
        `INSERT INTO ${table} (company_id, name, photo_path, legal_name, ice, city, address, legal_rev, created_by)
         VALUES ($1, $2, 'test/partner.jpg', $3, $4, $5, $6, 1, $7) RETURNING id::text AS id`,
        [companyId, name, `${name} SARL`, ice(i + (table === 'suppliers' ? 600 : 100)), CITIES[i % CITIES.length], `${i} Boulevard Zerktouni`, owner],
      );
      const id = rows[0]!.id;
      await q(
        `INSERT INTO text_checks (company_id, subject_type, subject_id, subject_rev, snapshot, status, requested_by, decided_by, decided_at)
         VALUES ($1, $2, $3, 1, $4::jsonb, 'approved', $5, $6, now())`,
        [companyId, table === 'customers' ? 'customer' : 'supplier', id, JSON.stringify({ legal_name: name }), owner, checker],
      );
      if (table === 'customers') await q('UPDATE customers SET payment_terms_days = 30 WHERE id = $1', [id]);
      return id;
    };
    for (let i = 1; i <= 44; i++) customers.push(await partner('customers', i));
    for (let i = 1; i <= 44; i++) suppliers.push(await partner('suppliers', i));
  });
  customers.unshift(c.partners.customer);
  suppliers.unshift(c.partners.supplier);

  // ---- units and a second warehouse
  const units: Record<string, string> = { piece: catalog.piece, box: catalog.box };
  for (const code of ['m', 'm2', 'kg', 'h', 'sac']) units[code] = (await c.op<{ id: string }>('owner', 'units.save', { code })).id;
  const warehouse2 = (await c.op<{ id: string }>('owner', 'locations.save', { kind: 'warehouse', name: 'Dépôt Nord Casablanca' })).id;

  // ---- 64 items: 40 stocked (with stock in both warehouses), 12 services, 12 manufactured (finished goods)
  const items: Seeded['items'] = [];
  const mk = async (i: number, kind: 'stock' | 'service' | 'made', name: string, unit: string, cost: number, sale: number, extra: object = {}) => {
    const code = `${kind === 'stock' ? 'MAT' : kind === 'service' ? 'SRV' : 'PF'}-${pad(i, 3)}`;
    const r = await c.op<{ id: string }>('owner', 'items.save', {
      code,
      name,
      baseUnitId: units[unit],
      costCentimes: kind === 'service' ? 0 : cost,
      itemType: kind === 'service' ? 'service' : 'stockable',
      salePriceCentimes: sale,
      saleVatRateBp: 2000,
      ...extra,
    });
    items.push({ id: r.id, code, name, unit, kind, cost });
    return r.id;
  };
  const stockNames = [
    ['Planche chêne massif 27 mm', 'm2', 38000], ['Panneau MDF 19 mm', 'm2', 12500], ['Contreplaqué marine 18 mm', 'm2', 21000],
    ['Vis agglo 4x40 (boîte)', 'box', 4500], ['Colle vinylique 5 kg', 'kg', 9500], ['Vernis polyuréthane 5 L', 'piece', 28500],
    ['Charnière inox 35 mm', 'piece', 1450], ['Poignée alu 160 mm', 'piece', 2900], ['Verre trempé 8 mm', 'm2', 26000],
    ['Profilé alu 6063 (barre 6 m)', 'piece', 31000], ['Ciment CPJ 45 (sac 50 kg)', 'sac', 6800], ['Sable lavé', 'kg', 35],
    ['Gravier 15/25', 'kg', 42], ['Fer à béton HA 10 (barre 12 m)', 'piece', 5200], ['Fer à béton HA 8 (barre 12 m)', 'piece', 3400],
    ['Brique creuse 12 trous', 'piece', 290], ['Parpaing 20x20x40', 'piece', 780], ['Carrelage grès 60x60', 'm2', 14500],
    ['Colle carrelage 25 kg', 'sac', 7200], ['Peinture acrylique blanche 25 kg', 'kg', 9800], ['Câble électrique 2,5 mm² (m)', 'm', 950],
    ['Disjoncteur 20 A', 'piece', 6500], ['Tube PVC Ø100 (3 m)', 'piece', 4200], ['Robinet mitigeur', 'piece', 38000],
    ['Cornière acier 40x40', 'm', 5800], ['Tôle acier 2 mm', 'm2', 24000], ['Baguette finition chêne', 'm', 1900],
    ['Papier abrasif grain 120', 'piece', 350], ['Lasure bois 2,5 L', 'piece', 17500], ['Plinthe MDF 80 mm', 'm', 1300],
    ['Pointes 60 mm (kg)', 'kg', 2200], ['Enduit de lissage 25 kg', 'sac', 8500], ['Joint silicone', 'piece', 4800],
    ['Rail tiroir 45 cm', 'piece', 5400], ['Coulisse porte coulissante', 'piece', 12500], ['Quincaillerie assortie', 'box', 3900],
    ['Mousse polyuréthane', 'piece', 7600], ['Tissu ameublement (m)', 'm', 6800], ['Sangle élastique', 'm', 800],
    ['Fil à plomb', 'piece', 1200],
  ] as const;
  let i = 1;
  for (const [name, unit, cost] of stockNames) {
    const tracked = i % 13 === 0;
    const id = await mk(i, 'stock', name, unit, cost, Math.round(cost * 1.45), tracked ? { tracksBatches: true } : {});
    // stock in the main warehouse (opening) and half of it also in the second one
    const qty = 40 + ((i * 17) % 160);
    if (tracked) {
      // a lot-tracked item takes its stock through a receipt with a lot (see the run-closing test, which makes its own lot)
      i++;
      continue;
    }
    await c.op('owner', 'stock.post', { itemId: id, locationId: catalog.warehouse, type: 'opening', qtyBase: qty, totalValueCentimes: qty * cost });
    if (i % 2 === 0) await c.op('owner', 'stock.post', { itemId: id, locationId: warehouse2, type: 'opening', qtyBase: Math.round(qty / 2), totalValueCentimes: Math.round(qty / 2) * cost });
    i++;
  }
  const serviceNames = ['Pose et montage', 'Main-d\'œuvre menuisier', 'Main-d\'œuvre maçon', 'Transport chantier', 'Livraison', 'Étude et plans', 'Sous-traitance électricité', 'Sous-traitance plomberie', 'Location échafaudage', 'Nettoyage de fin de chantier', 'Déplacement technicien', 'Mesures sur site'];
  for (const name of serviceNames) await mk(i++, 'service', name, 'h', 0, 30000 + (i % 7) * 5000);
  const madeNames = ['Table chêne 180', 'Chaise hêtre', 'Armoire 2 portes', 'Étagère murale', 'Porte intérieure chêne', 'Fenêtre aluminium 120x100', 'Cuisine équipée 3 m', 'Bureau direction', 'Lit 160 massif', 'Placard sur mesure', 'Escalier chêne 14 marches', 'Garde-corps inox'];
  const madeIds: string[] = [];
  for (const name of madeNames) madeIds.push(await mk(i++, 'made', name, 'piece', 0, 85000 + (i % 9) * 60000));

  // ---- employees with an hourly cost (the owner's own, 6 workers, one with no hourly cost)
  const employees: Seeded['employees'] = [];
  await t.asAdmin(async (q) => {
    const emp = async (name: string, hourly: number | null, userId: string | null = null) => {
      const rows = await q<{ id: string }>(
        `INSERT INTO employees (company_id, display_name, face_photo_path, hourly_cost_centimes, user_id) VALUES ($1, $2, 'placeholder:web', $3, $4) RETURNING id::text AS id`,
        [companyId, name, hourly ?? 0, userId],
      );
      employees.push({ id: rows[0]!.id, name, hourly: hourly ?? 0 });
    };
    await emp('Youssef El Idrissi', 8000, owner);
    await emp('Rachid Alaoui', 6000, company.userIds.production);
    for (const [n, h] of [['Karim Ouali', 5500], ['Said Mansouri', 5000], ['Hassan Benali', 4500], ['Abdelkader Zouhair', 4000], ['Ouvrier sans coût', null]] as const) await emp(n, h);
  });

  // ---- manufactured products with steps (each tied to a finished item)
  const products: Seeded['products'] = [];
  await t.asAdmin(async (q) => {
    for (let k = 0; k < 5; k++) {
      const name = madeNames[k]!;
      const pr = await q<{ id: string }>(`INSERT INTO products (company_id, name, photo_path, stock_item_id) VALUES ($1, $2, 'test/p.jpg', $3) RETURNING id::text AS id`, [companyId, name, madeIds[k]]);
      const steps: string[] = [];
      for (const [pos, sname] of ['Découpe', 'Assemblage', 'Finition', 'Contrôle'].entries()) {
        const s = await q<{ id: string }>(`INSERT INTO product_steps (company_id, product_id, position, name, photo_path) VALUES ($1, $2, $3, $4, 'test/s.jpg') RETURNING id::text AS id`, [companyId, pr[0]!.id, pos + 1, sname]);
        steps.push(s[0]!.id);
      }
      products.push({ id: pr[0]!.id, name, steps, stockItemId: madeIds[k]! });
    }
    const noStock = await q<{ id: string }>(`INSERT INTO products (company_id, name, photo_path) VALUES ($1, 'Pièce sur plan (sans article)', 'test/p.jpg') RETURNING id::text AS id`, [companyId]);
    const s = await q<{ id: string }>(`INSERT INTO product_steps (company_id, product_id, position, name, photo_path) VALUES ($1, $2, 1, 'Fabrication', 'test/s.jpg') RETURNING id::text AS id`, [companyId, noStock[0]!.id]);
    products.push({ id: noStock[0]!.id, name: 'Pièce sur plan (sans article)', steps: [s[0]!.id], stockItemId: null });
  });

  return { customers, suppliers, items, units, warehouse2, employees, products, longCustomer: customers[11]! };
}
