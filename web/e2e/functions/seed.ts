// Function-test seed (ventes group): realistic volume through the REAL ops, then dates spread over 6 months.
// Run after server.ts is up: node api/node_modules/tsx/dist/cli.mjs web/e2e/functions/seed.ts
import { writeFileSync } from 'node:fs';
import { readState, sessionFor, sqlReplica, uuid, STATE_FILE, type Session } from './lib.js';

const st = readState();
const owner = await sessionFor('owner', 3);
const checker = await sessionFor('checker', 3);
const ventes = await sessionFor('ventes', 3);

let seedRng = 20261211;
const rnd = () => {
  seedRng = (seedRng + 0x6d2b79f5) | 0;
  let t = Math.imul(seedRng ^ (seedRng >>> 15), 1 | seedRng);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const pick = <T>(a: readonly T[]): T => a[Math.floor(rnd() * a.length)]!;
const between = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1));
const log = (...a: unknown[]) => console.log(...a);
const failures: string[] = [];
async function tryOp<T = any>(s: Session, name: string, input: object): Promise<T | null> {
  const r = await s.raw(name, input);
  if (r.status !== 200) {
    failures.push(`${name} ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
    return null;
  }
  return (r.body as { data: T }).data;
}

// ---- units ---------------------------------------------------------------------------------------
const unitId: Record<string, string> = { piece: st.catalog.piece, box: st.catalog.box };
for (const code of ['m2', 'kg', 'h', 'ml', 'litre', 'carton']) unitId[code] = (await owner.op<{ id: string }>('units.save', { code })).id;
const piece = unitId.piece!;
const stockableIds = new Set<string>();

// ---- warehouses ----------------------------------------------------------------------------------
const mainWh = st.catalog.warehouse;
const nordWh = (await owner.op<{ id: string }>('locations.save', { kind: 'warehouse', name: 'Dépôt Nord (Casablanca)' })).id;

// ---- items (68) ----------------------------------------------------------------------------------
type ItemSpec = { code: string; name: string; unit: string; price: number; cost: number; vat?: number; type?: 'stockable' | 'service' | 'consumable'; batches?: boolean; policy?: 'order' | 'delivery' };
const goods: ItemSpec[] = [
  ['CH180', 'Table chêne massif 180 cm', 'piece', 450000, 290000],
  ['CHA-H', 'Chaise hêtre', 'piece', 85000, 52000],
  ['ARM2', 'Armoire 2 portes', 'piece', 720000, 480000],
  ['ETA-M', 'Étagère murale', 'piece', 64000, 38000],
  ['MDF18', 'Panneau MDF 18 mm 2,44 x 1,22', 'piece', 21500, 14200],
  ['CTP12', 'Contreplaqué okoumé 12 mm', 'piece', 33500, 22000],
  ['MEL16', 'Mélaminé blanc 16 mm', 'piece', 28500, 18400],
  ['PLA-T', 'Planche de thuya brut', 'm2', 98000, 61000],
  ['VIS45', 'Vis agglo 4 x 45 (boîte de 200)', 'box', 3800, 2100],
  ['VIS60', 'Vis agglo 5 x 60 (boîte de 100)', 'box', 3200, 1700],
  ['CHEV8', 'Chevilles Ø8 (sachet)', 'piece', 900, 450],
  ['CHARN', 'Charnière à ressort 35 mm', 'piece', 1450, 780],
  ['GLISS', 'Coulisse à billes 450 mm (paire)', 'piece', 5200, 3100],
  ['POIG', 'Poignée inox 128 mm', 'piece', 2600, 1300],
  ['VERN5', 'Vernis polyuréthane 5 L', 'litre', 62000, 41000, 2000, 'consumable'],
  ['LASUR', 'Lasure teck 2,5 L', 'litre', 31000, 19500, 2000, 'consumable'],
  ['COLLE', 'Colle bois D3 5 kg', 'kg', 28500, 17000, 2000, 'consumable'],
  ['PONCE', 'Papier abrasif grain 120 (rouleau)', 'piece', 8900, 5200, 2000, 'consumable'],
  ['LAME', 'Lame de scie circulaire Ø250', 'piece', 34000, 21000],
  ['VITRE', 'Vitre trempée 8 mm sur mesure', 'm2', 78000, 52000],
  ['MIROIR', 'Miroir 5 mm biseauté', 'm2', 64000, 41000],
  ['TISS', 'Tissu ameublement velours', 'ml', 17500, 9800],
  ['MOUSS', 'Mousse polyuréthane 30 kg/m3', 'm2', 12500, 7400],
  ['CANAP', 'Canapé 3 places velours', 'piece', 1250000, 830000],
  ['LIT160', 'Lit 160 x 200 avec sommier', 'piece', 980000, 640000],
  ['COMM', 'Commode 4 tiroirs', 'piece', 540000, 355000],
  ['BUREAU', 'Bureau de direction 160 cm', 'piece', 680000, 440000],
  ['FAUT', 'Fauteuil de bureau ergonomique', 'piece', 245000, 160000],
  ['CUIS1', 'Cuisine équipée (module bas 60)', 'piece', 310000, 205000],
  ['PORT1', 'Porte intérieure isoplane 83 cm', 'piece', 98000, 62000],
  ['PORT2', 'Porte d’entrée en bois massif', 'piece', 1450000, 940000],
  ['FEN1', 'Fenêtre aluminium 120 x 100', 'piece', 215000, 142000],
  ['PARQ', 'Parquet stratifié 8 mm', 'm2', 14500, 9200],
  ['PLINT', 'Plinthe MDF 7 cm (2,4 m)', 'piece', 4200, 2400],
  ['SERR', 'Serrure 3 points', 'piece', 38000, 24000],
  ['ROUL', 'Roulettes pivotantes (jeu de 4)', 'piece', 4800, 2500],
  ['LED1', 'Bandeau LED 5 m', 'piece', 12000, 7000],
  ['SPOT', 'Spot encastrable LED', 'piece', 3500, 1900],
  ['CABLE', 'Câble électrique 2,5 mm² (100 m)', 'piece', 68000, 49000],
  ['TUBE', 'Tube carré acier 40 x 40', 'ml', 3900, 2500],
  ['PEINT', 'Peinture acrylique blanche 20 L', 'litre', 89000, 58000, 2000, 'consumable'],
  ['LOTCOL', 'Colle en cartouche PU (lot)', 'piece', 6400, 3500, 2000, 'consumable', true],
  ['LOTVER', 'Vernis marine (lot)', 'litre', 11800, 7600, 2000, 'consumable', true],
  ['LOTSIL', 'Silicone sanitaire (lot)', 'piece', 4200, 2300, 2000, 'consumable', true],
  ['LOTMOUS', 'Mousse expansive (lot)', 'piece', 5600, 3100, 2000, 'consumable', true],
  ['LOTHUI', 'Huile de teck (lot)', 'litre', 14900, 9300, 2000, 'consumable', true],
  ['BIB', 'Bibliothèque modulable', 'piece', 420000, 275000],
  ['TABLB', 'Table basse en noyer', 'piece', 195000, 124000],
  ['BANC', 'Banc d’entrée rembourré', 'piece', 128000, 80000],
  ['DRESS', 'Dressing sur mesure (ml)', 'ml', 280000, 175000],
  ['LAV', 'Meuble de salle de bain 80 cm', 'piece', 360000, 235000],
  ['TERR', 'Lame de terrasse en pin traité', 'm2', 38000, 24000],
  ['PERG', 'Pergola bois 3 x 3 m', 'piece', 1890000, 1250000],
  ['CLOT', 'Clôture bois (panneau)', 'piece', 52000, 31000],
  ['BOIT', 'Boîte aux lettres inox', 'piece', 14500, 8200],
  ['ECRAN', 'Écran de télévision 55"', 'piece', 540000, 410000],
].map(([code, name, unit, price, cost, vat, type, batches]) => ({
  code: code as string,
  name: name as string,
  unit: unit as string,
  price: price as number,
  cost: cost as number,
  vat: (vat as number | undefined) ?? 2000,
  type: ((type as ItemSpec['type']) ?? 'stockable') as ItemSpec['type'],
  batches: Boolean(batches),
  policy: 'order' as const,
}));
const services: ItemSpec[] = [
  ['SRV-POSE', 'Pose et montage (par heure)', 'h', 30000, 12000],
  ['SRV-LIV', 'Livraison et installation', 'piece', 45000, 20000],
  ['SRV-ETUDE', 'Étude et plan d’agencement', 'piece', 150000, 60000],
  ['SRV-REP', 'Réparation sur site', 'h', 28000, 11000],
  ['SRV-DEP', 'Déplacement hors Settat', 'piece', 35000, 18000],
  ['SRV-DEPOSE', 'Dépose et évacuation', 'piece', 22000, 9000],
  ['SRV-CONS', 'Conseil décoration (demi-journée)', 'piece', 90000, 30000],
  ['SRV-MESU', 'Prise de cotes sur place', 'piece', 20000, 8000],
  ['SRV-FORM', 'Formation à l’entretien des meubles', 'piece', 60000, 25000, 1000],
  ['SRV-MAINT', 'Contrat de maintenance annuel', 'piece', 240000, 90000, 1000],
].map(([code, name, unit, price, cost, vat]) => ({ code: code as string, name: name as string, unit: unit as string, price: price as number, cost: cost as number, vat: (vat as number | undefined) ?? 2000, type: 'service' as const, batches: false, policy: 'order' as const }));
const allItems = [...goods, ...services];
const itemId: Record<string, string> = {};
const itemSpec: Record<string, ItemSpec> = {};
for (const it of allItems) {
  const r = await tryOp<{ id: string }>(owner, 'items.save', {
    code: it.code,
    name: it.name,
    baseUnitId: unitId[it.unit] ?? piece,
    itemType: it.type,
    salePriceCentimes: it.price,
    saleVatRateBp: it.vat,
    defaultSaleVatRateBp: it.vat,
    costCentimes: it.cost,
    minQtyBase: it.type === 'stockable' ? between(2, 12) : null,
    tracksBatches: it.batches,
    category: it.type === 'service' ? 'Services' : it.batches ? 'Produits à lots' : it.unit === 'm2' || it.unit === 'ml' ? 'Matières premières' : 'Meubles et quincaillerie',
    invoicePolicy: it.type === 'stockable' ? pick(['order', 'delivery', 'delivery']) : 'order',
  });
  if (r) {
    itemId[it.code] = r.id;
    if (it.type !== 'service') stockableIds.add(r.id);
    itemSpec[it.code] = it;
  }
}
// packaging + barcode on a few
for (const [code, label, factor] of [['VIS45', 'Carton de 12', 12], ['CHEV8', 'Carton de 50', 50], ['PLINT', 'Botte de 10', 10]] as const) {
  await tryOp(owner, 'items.save', { id: itemId[code], packagings: [{ unitId: code === 'VIS45' ? unitId.carton! : st.catalog.box, factorToBase: factor, label, forSale: true, forPurchase: true }], barcodes: [{ code: `611${between(1000000000, 9999999999)}`, unitId: null }] });
}
log('items', Object.keys(itemId).length);

// ---- opening stock ------------------------------------------------------------------------------
for (const it of goods.filter((g) => !g.batches)) {
  const qty = between(220, 520);
  await tryOp(owner, 'stock.post', { clientEventId: uuid(), itemId: itemId[it.code], locationId: mainWh, type: 'opening', qtyBase: qty, totalValueCentimes: qty * it.cost });
  if (rnd() < 0.5) await tryOp(owner, 'stock.post', { clientEventId: uuid(), itemId: itemId[it.code], locationId: nordWh, type: 'opening', qtyBase: between(2, 40), totalValueCentimes: 0 });
}
// lot items: through a goods receipt (batch number + expiry)
const lotItems = goods.filter((g) => g.batches);
for (let i = 0; i < lotItems.length; i++) {
  const it = lotItems[i]!;
  const exp = (days: number) => new Date(Date.now() + days * 86400_000).toISOString().slice(0, 10);
  const rec = await tryOp<{ id: string }>(owner, 'receipts.draft', {
    clientEventId: uuid(),
    supplierId: st.supplierId,
    lines: [
      { itemId: itemId[it.code], qty: 40, batchNumber: `L${2610 + i}A`, expiryDate: exp(i === 0 ? 12 : 200 + i * 30) },
      { itemId: itemId[it.code], qty: 20, batchNumber: `L${2610 + i}B`, expiryDate: exp(i === 1 ? -5 : 400) },
    ],
  });
  if (rec) {
    const lines = [
      { itemId: itemId[it.code], unitId: null, qty: 40, description: null, batchNumber: `L${2610 + i}A`, expiryDate: exp(i === 0 ? 12 : 200 + i * 30), poLineId: null, lineTotalCentimes: 40 * it.cost, vatCentimes: Math.round(40 * it.cost * 0.2) },
      { itemId: itemId[it.code], unitId: null, qty: 20, description: null, batchNumber: `L${2610 + i}B`, expiryDate: exp(i === 1 ? -5 : 400), poLineId: null, lineTotalCentimes: 20 * it.cost, vatCentimes: Math.round(20 * it.cost * 0.2) },
    ];
    await tryOp(owner, 'receipts.update', { clientEventId: uuid(), receiptId: rec.id, header: {}, lines });
    await tryOp(owner, 'receipts.post', { clientEventId: uuid(), receiptId: rec.id, confirmOver: true });
  }
}

// ---- customers (46) -----------------------------------------------------------------------------
const cityList = ['Settat', 'Casablanca', 'Berrechid', 'Mohammedia', 'El Jadida', 'Khouribga', 'Marrakech', 'Rabat', 'Benslimane', 'Médiouna', 'Nouaceur', 'Fès', 'Tanger'];
const companyNames = [
  'Menuiserie Atlas', 'Hôtel Riad Al Andalous', 'Cabinet Architecte Bennani', 'Société Dar Al Khayr', 'Pharmacie Ibn Sina', 'Café de la Place Hassan II', 'Clinique du Parc',
  'Résidence Les Jardins d’Anfa', 'École Privée Al Amal', 'Cabinet Dentaire Tazi', 'Promotion Immobilière Chaouia', 'Boulangerie Patisserie Ennour', 'Agence Voyages Sahara',
  'Entreprise Générale de Bâtiment Rochdi', 'Cabinet d’Avocats Benkirane & Associés', 'Restaurant Le Souk', 'Coopérative Agricole Doukkala', 'Auto-École La Réussite',
  'Imprimerie Moderne du Maroc', 'Laboratoire d’Analyses Médicales Fath', 'Gîte Dar Zitoun', 'Lycée Mohammed V', 'SARL Bois et Dérivés du Centre', 'Décoration Intérieure Ghita',
  'Fondation pour la Promotion de l’Artisanat et des Métiers Traditionnels de la Région de Casablanca-Settat', 'Association Marocaine pour l’Education et la Formation des Jeunes',
  'Groupe Immobilier et Touristique Atlantique Méditerranée Holding SA', 'Société Anonyme Marocaine d’Équipements Industriels et de Maintenance',
];
const peopleNames = ['Mohamed Alaoui', 'Fatima Zahra Benali', 'Youssef Amrani', 'Khadija Idrissi', 'Hassan Berrada', 'Salma Cherkaoui', 'Rachid El Fassi', 'Amina Lahlou', 'Omar Tazi', 'Nadia Skalli',
  'Karim Bennis', 'Leila Mansouri', 'Abdelaziz Ouazzani', 'Imane Sebti', 'Yassine Kabbaj', 'Samira El Khattabi', 'Mehdi Squalli', 'Hajar Filali'];
const longNoSpace = 'ÉtablissementsdeconstructionetdetravauxpublicsdelaprovincedebenslimaneetregionscirconvoisinesSARLAU';
const customerIds: string[] = [];
const customerInfo: { id: string; name: string; company: boolean }[] = [];
let iceCounter = 100;
const mkIce = () => String(iceCounter++).padStart(15, '0');
const names = [...companyNames.map((n) => ({ n, c: true })), ...peopleNames.map((n) => ({ n, c: false })), { n: longNoSpace, c: true }];
for (const { n, c } of names) {
  const phoneN = `06 ${between(10, 99)} ${between(10, 99)} ${between(10, 99)} ${between(10, 99)}`;
  const r = await tryOp<{ id: string }>(owner, 'customers.create', {
    name: n,
    legal: {
      isCompany: c,
      legalName: c ? n : undefined,
      ice: c ? mkIce() : undefined,
      taxId: c ? String(between(10000000, 49999999)) : undefined,
      tradeRegister: c ? String(between(1000, 99999)) : undefined,
      tradeRegisterCity: c ? pick(['Settat', 'Casablanca', 'Berrechid']) : undefined,
      professionalTax: c ? String(between(10000000, 99999999)) : undefined,
      address: `${between(1, 240)} ${pick(['Rue', 'Avenue', 'Boulevard', 'Lotissement'])} ${pick(['Mohammed V', 'Hassan II', 'Al Massira', 'Zerktouni', 'des FAR', 'Lalla Yacout', 'Ibn Batouta'])}`,
      city: pick(cityList),
      phone: phoneN,
      paymentTermsDays: pick([0, 15, 30, 30, 45, 60, 90]),
    },
  });
  if (r) {
    customerIds.push(r.id);
    customerInfo.push({ id: r.id, name: n, company: c });
  }
}
log('customers', customerIds.length);
// ---- suppliers (42) -----------------------------------------------------------------------------
const supplierNames = ['Bois du Nord SA', 'Quincaillerie Générale de Casablanca', 'Panneaux & Dérivés du Maroc', 'Vernis Peintures Rif', 'Tissus Ameublement Fès', 'Aluminium Atlas', 'Verrerie du Centre', 'Mousse Expansée SARL',
  'Importation Bois Exotiques', 'Électro Lumière', 'Transport Express Settat', 'Colles et Adhésifs Maroc', 'Outillage Pro', 'Acier Tube Industries', 'Papeterie Bureau Plus', 'Emballage Carton Chaouia'];
const supplierIds: string[] = [st.supplierId];
for (let i = 0; i < 40; i++) {
  const n = i < supplierNames.length ? supplierNames[i]! : `${pick(['Fournitures', 'Comptoir', 'Établissements', 'Société'])} ${pick(['Zahra', 'Atlas', 'El Amal', 'Doukkala', 'Souss', 'Tadla'])} ${i}`;
  const r = await tryOp<{ id: string }>(owner, 'suppliers.create', {
    name: i === 7 ? 'Société Marocaine de Fabrication de Matériaux de Construction et de Quincaillerie du Grand Casablanca' : n,
    legal: { isCompany: true, legalName: n, ice: mkIce(), taxId: String(between(10000000, 49999999)), tradeRegister: String(between(1000, 99999)), tradeRegisterCity: 'Casablanca', address: `Zone industrielle ${i + 1}`, city: pick(cityList), phone: `05 22 ${between(10, 99)} ${between(10, 99)} ${between(10, 99)}`, paymentTermsDays: pick([30, 60, 90]) },
  });
  if (r) supplierIds.push(r.id);
}
log('suppliers', supplierIds.length);
// checker approves all waiting checks except the last 4 customers' (kept waiting to show the banner) and 2 rejected
const waiting = await checker.op<{ id: string; subjectType: string; subjectId: string }[]>('checks.waiting', {});
const keepWaiting = new Set(customerIds.slice(-3));
const rejectIds = new Set(customerIds.slice(-5, -3));
for (const w of waiting) {
  if (w.subjectType === 'customer' && keepWaiting.has(w.subjectId)) continue;
  await tryOp(checker, 'checks.decide', { checkId: w.id, approve: !(w.subjectType === 'customer' && rejectIds.has(w.subjectId)), note: rejectIds.has(w.subjectId) ? 'ICE illisible sur le justificatif' : null });
}
const usable = customerIds.slice(0, -5);

// ---- delivery zones, salesperson, price lists --------------------------------------------------------------
const zones: string[] = [];
for (const z of ['Settat centre', 'Casablanca', 'Berrechid / Médiouna', 'Axe Marrakech']) zones.push((await owner.op<{ id: string }>('delivery_zones.save', { name: z })).id);
for (let i = 0; i < usable.length; i++) {
  if (i % 3 === 0) await tryOp(owner, 'customers.set_salesperson', { customerId: usable[i], userId: st.userIds.rep });
  else if (i % 3 === 1) await tryOp(owner, 'customers.set_salesperson', { customerId: usable[i], userId: st.userIds.ventes });
  if (i % 4 === 0) await tryOp(owner, 'customers.set_visit', { customerId: usable[i], zoneId: pick(zones), visitNote: pick(['Passer le lundi matin', 'Appeler avant de venir', 'Livraison côté arrière', null]) });
}
const plRevendeurs = (await owner.op<{ id: string }>('price_lists.save', { name: 'Revendeurs', isDefault: false })).id;
const plGrossistes = (await owner.op<{ id: string }>('price_lists.save', { name: 'Grossistes -15 %', isDefault: false, validFrom: '2026-01-01', validTo: '2026-12-31' })).id;
const plOld = (await owner.op<{ id: string }>('price_lists.save', { name: 'Tarif 2025 (ancien)', isDefault: false })).id;
await tryOp(owner, 'price_list_rules.save', { priceListId: plRevendeurs, itemId: null, discountBp: 1000, minQty: 0 });
await tryOp(owner, 'price_list_rules.save', { priceListId: plRevendeurs, itemId: itemId.CH180, fixedPriceCentimes: 400000, minQty: 3 });
await tryOp(owner, 'price_list_rules.save', { priceListId: plGrossistes, itemId: null, discountBp: 1500, minQty: 0 });
await tryOp(owner, 'price_list_rules.save', { priceListId: plGrossistes, itemId: itemId.MDF18, fixedPriceCentimes: 17500, minQty: 20 });
await tryOp(owner, 'price_lists.archive', { id: plOld });
await tryOp(owner, 'customers.set_price_list', { customerId: usable[0], priceListId: plRevendeurs });
await tryOp(owner, 'customers.set_price_list', { customerId: usable[1], priceListId: plGrossistes });
await tryOp(owner, 'customer_prices.save', { customerId: usable[0], itemId: itemId.CHA_H ?? itemId['CHA-H'], priceCentimes: 78000 });
await tryOp(owner, 'customer_prices.save', { customerId: usable[0], itemId: itemId.MDF18, priceCentimes: 19900 });

// ---- documents ------------------------------------------------------------------------------------
const stockable = goods.filter((g) => !g.batches).map((g) => g.code);
const svc = services.map((s) => s.code);
function mkLines(n: number, big = false) {
  const lines: any[] = [];
  const used = new Set<string>();
  for (let i = 0; i < n; i++) {
    const code = rnd() < 0.18 ? pick(svc) : pick(stockable);
    if (used.has(code)) continue;
    used.add(code);
    const it = itemSpec[code]!;
    lines.push({ itemId: itemId[code], description: it.name, unitId: unitId[it.unit] ?? piece, qty: it.type === 'service' ? between(1, 6) : between(1, 8), unitPriceCentimes: it.price, vatRateBp: it.vat });
  }
  if (big) lines.push({ description: 'Agencement complet sur mesure — lot menuiserie', qty: 1, unitPriceCentimes: 123456789, vatRateBp: 2000 });
  return lines.length ? lines : [{ description: 'Pose et montage', qty: 2, unitPriceCentimes: 30000, vatRateBp: 2000 }];
}
interface Chain { quoteId?: string; orderId?: string; invoiceIds: string[]; deliveryIds: string[]; paymentIds: string[]; shift: number; kind: string; customerId: string }
const chains: Chain[] = [];
const today = new Date();
const customersForDocs = usable;
async function newQuote(kind: string): Promise<Chain | null> {
  const customerId = pick(customersForDocs);
  const q = await tryOp<{ id: string }>(ventes, 'quotes.create', { customerId, lines: mkLines(between(1, 5), kind === 'big'), clientEventId: uuid() });
  if (!q) return null;
  const ch: Chain = { quoteId: q.id, invoiceIds: [], deliveryIds: [], paymentIds: [], shift: between(1, 175), kind, customerId };
  chains.push(ch);
  return ch;
}
const confirmQuote = async (ch: Chain) => {
  const r = await tryOp<{ orderId: string }>(ventes, 'quotes.confirm', { quoteId: ch.quoteId });
  if (r) ch.orderId = r.orderId;
  return r?.orderId;
};
async function invoiceFromOrder(ch: Chain): Promise<string | null> {
  const o = await owner.op<any>('orders.get', { orderId: ch.orderId });
  const lines = o.lines
    .filter((l: any) => Number(l.toInvoiceLineQty) > 0)
    .map((l: any) => ({ itemId: l.itemId ?? undefined, description: l.description, unitId: l.unitId ?? undefined, qty: Number(l.toInvoiceLineQty), unitPriceCentimes: l.unitPriceCentimes, vatRateBp: l.vatRateBp, salesOrderLineId: l.orderLineId }));
  if (!lines.length) return null;
  const inv = await tryOp<{ id: string }>(ventes, 'invoices.create', { clientEventId: uuid(), customerId: ch.customerId, lines, salesOrderId: ch.orderId });
  if (inv) ch.invoiceIds.push(inv.id);
  return inv?.id ?? null;
}
async function deliverAll(ch: Chain, partial = false, post = true): Promise<string | null> {
  const o = await owner.op<any>('orders.get', { orderId: ch.orderId });
  const lines = o.lines
    .filter((l: any) => l.itemId && stockableIds.has(l.itemId) && Number(l.orderedQty) - Number(l.deliveredLineQty ?? 0) > 0)
    .map((l: any) => ({ itemId: l.itemId, unitId: l.unitId ?? undefined, qty: partial ? Math.max(1, Math.floor(Number(l.qty) / 2)) : Number(l.qty), salesOrderLineId: l.orderLineId }));
  if (!lines.length) return null;
  const d = await tryOp<{ id: string }>(ventes, 'deliveries.create', { clientEventId: uuid(), customerId: ch.customerId, lines, salesOrderId: ch.orderId });
  if (!d) return null;
  ch.deliveryIds.push(d.id);
  if (post) await tryOp(owner, 'deliveries.post', { clientEventId: uuid(), deliveryNoteId: d.id });
  return d.id;
}
const postInvoice = async (id: string) => {
  let r = await owner.raw('invoices.post', { invoiceId: id });
  if (r.status === 409 && r.body?.code === 'check_required') {
    await owner.raw('invoices.request_check', { invoiceId: id });
    const w = await checker.op<{ id: string; subjectType: string }[]>('checks.waiting', {});
    for (const c of w.filter((x) => x.subjectType === 'invoice' || x.subjectType === 'company_legal')) await checker.raw(c.subjectType === 'company_legal' ? 'checks.decide_company_legal' : 'checks.decide', { checkId: c.id, approve: true, note: null });
    r = await owner.raw('invoices.post', { invoiceId: id });
  }
  if (r.status !== 200) failures.push(`invoices.post ${r.status} ${JSON.stringify(r.body).slice(0, 160)}`);
  return r.status === 200;
};
async function pay(ch: Chain, invoiceId: string, fraction: number, method: 'cash' | 'cheque' | 'transfer' | 'lcn' = 'transfer') {
  const inv = await owner.op<any>('invoices.get', { invoiceId });
  const total = Number(inv.ttcCentimes);
  const amount = fraction >= 1 ? total : Math.max(100, Math.floor((total * fraction) / 100) * 100);
  const instrument = method === 'cheque' ? { instrumentNumber: `CHQ${between(100000, 999999)}`, bankName: 'Attijariwafa bank', drawerName: 'Client' } : method === 'lcn' ? { instrumentNumber: `LCN${between(100000, 999999)}`, dueDate: '2027-01-15' } : {};
  const p = await tryOp<{ id: string }>(owner, 'payments.record', { clientEventId: uuid(), customerId: ch.customerId, method, amountCentimes: amount, paidOn: today.toISOString().slice(0, 10), instrument, allocations: [{ documentId: invoiceId, amountCentimes: amount }] });
  if (p) ch.paymentIds.push(p.id);
}

const plan: [string, number][] = [
  ['draft', 10], ['sent', 12], ['refused', 5], ['cancelled', 4], ['big', 1], ['order', 12], ['delivered', 8], ['partial_delivery', 4], ['invoice_draft', 7], ['invoice_posted', 14], ['invoice_partial', 6], ['invoice_paid', 12], ['credit_note', 3], ['cancelled_order', 3],
];
for (const [kind, count] of plan) {
  for (let i = 0; i < count; i++) {
    const ch = await newQuote(kind);
    if (!ch) continue;
    switch (kind) {
      case 'draft':
      case 'big':
        break;
      case 'sent':
        await tryOp(ventes, 'quotes.send', { quoteId: ch.quoteId });
        break;
      case 'refused':
        await tryOp(ventes, 'quotes.send', { quoteId: ch.quoteId });
        await tryOp(ventes, 'quotes.refuse', { quoteId: ch.quoteId });
        break;
      case 'cancelled':
        await tryOp(ventes, 'quotes.cancel', { quoteId: ch.quoteId });
        break;
      case 'order':
        await confirmQuote(ch);
        break;
      case 'delivered':
        if (await confirmQuote(ch)) await deliverAll(ch);
        break;
      case 'partial_delivery':
        if (await confirmQuote(ch)) await deliverAll(ch, true);
        break;
      case 'invoice_draft':
        if (await confirmQuote(ch)) {
          await deliverAll(ch);
          await invoiceFromOrder(ch);
        }
        break;
      case 'invoice_posted':
      case 'invoice_partial':
      case 'invoice_paid':
      case 'credit_note':
        if (await confirmQuote(ch)) {
          await deliverAll(ch);
          const inv = await invoiceFromOrder(ch);
          if (inv) {
            await postInvoice(inv);
            if (kind === 'invoice_partial') await pay(ch, inv, 0.4, pick(['cash', 'cheque', 'transfer']));
            if (kind === 'invoice_paid') await pay(ch, inv, 1, pick(['cash', 'cheque', 'transfer', 'lcn']));
            if (kind === 'credit_note') {
              const det = await owner.op<any>('invoices.get', { invoiceId: inv });
              const l0 = det.lines?.[0];
              if (l0) {
                const cn = await tryOp<{ id: string }>(owner, 'credit_notes.create', { clientEventId: uuid(), invoiceId: inv, lines: [{ invoiceLineId: l0.lineId, qty: Math.min(1, Number(l0.qty)), returnTo: l0.itemId ? 'stock' : undefined }] });
                if (cn) {
                  ch.invoiceIds.push(cn.id);
                  await tryOp(owner, 'credit_notes.post', { clientEventId: uuid(), creditNoteId: cn.id });
                }
              }
            }
          }
        }
        break;
      case 'cancelled_order':
        if (await confirmQuote(ch)) await tryOp(ventes, 'orders.cancel', { orderId: ch.orderId });
        break;
    }
  }
  log(kind, count, 'chains so far', chains.length);
}
// free-form draft + posted invoices (no order)
for (let i = 0; i < 6; i++) {
  const customerId = pick(customersForDocs);
  const inv = await tryOp<{ id: string }>(ventes, 'invoices.create', { clientEventId: uuid(), customerId, lines: [{ description: 'Prestation de service — pose', qty: between(1, 5), unitPriceCentimes: 30000, vatRateBp: 2000 }] });
  if (!inv) continue;
  const ch: Chain = { invoiceIds: [inv.id], deliveryIds: [], paymentIds: [], shift: between(1, 170), kind: 'free_invoice', customerId };
  chains.push(ch);
  if (i % 2 === 0) await postInvoice(inv.id);
}
log('chains', chains.length, 'failures so far', failures.length);

// ---- credit: limits, one customer on hold ------------------------------------------------------------------
await tryOp(owner, 'customers.set_credit', { clientEventId: uuid(), customerId: usable[2], creditLimitCentimes: 500000, maxOverdueDays: 30 });
await tryOp(owner, 'customers.set_credit', { clientEventId: uuid(), customerId: usable[3], creditLimitCentimes: 100000000, maxOverdueDays: 60 });
await tryOp(owner, 'customers.set_credit_hold', { clientEventId: uuid(), customerId: usable[4], onHold: true, reason: 'Chèque impayé de mars — en attente de régularisation' });
await tryOp(owner, 'company.set_credit_warn_pct', { pct: 80 });
await tryOp(owner, 'discount_limits.set', { roleId: st.roleIds.ventes, userId: null, maxDiscountBp: 1000 });
await tryOp(owner, 'discount_limits.set', { roleId: st.roleIds.rep, userId: null, maxDiscountBp: 500 });

// ---- CRM -----------------------------------------------------------------------------------------------------
const tagIds: string[] = [];
for (const [name, color] of [['Chantier', 1], ['Particulier', 4], ['Prescripteur', 8], ['Urgent', 2], ['Grand compte', 9]] as const) {
  const r = await tryOp<{ id: string }>(owner, 'crm_tags.save', { name, color });
  if (r) tagIds.push(r.id);
}
const lostReasons: string[] = [];
for (const name of ['Prix trop élevé', 'A choisi un concurrent', 'Projet abandonné', 'Délai trop long']) {
  const r = await tryOp<{ id: string }>(owner, 'crm_lost_reasons.save', { name, active: true });
  if (r) lostReasons.push(r.id);
}
await tryOp(owner, 'crm_lost_reasons.save', { name: 'Ancien motif (inactif)', active: false });
const stages = await owner.op<{ id: string; name: string; isWon: boolean }[]>('crm_stages.list', {});
const opps: string[] = [];
const oppTitles = ['Cuisine sur mesure villa Anfa', 'Dressing chambre parentale', 'Agencement bureau 12 postes', 'Porte d’entrée en bois massif', 'Rénovation boutique centre-ville', 'Mobilier hôtel 24 chambres', 'Bibliothèque salon', 'Escalier en chêne', 'Meubles de cuisine résidence', 'Pergola jardin', 'Façade bois restaurant', 'Mobilier scolaire 30 tables', 'Parquet appartement 120 m²', 'Placards intégrés', 'Salle de réunion', 'Comptoir d’accueil clinique', 'Menuiserie extérieure lotissement', 'Mobilier de terrasse café'];
for (let i = 0; i < 40; i++) {
  const stage = stages[i % Math.max(1, stages.length - 1)]!;
  const withCustomer = i % 3 === 0;
  const r = await tryOp<{ id: string }>(owner, 'opportunities.create', {
    clientEventId: uuid(),
    name: i < oppTitles.length ? oppTitles[i] : `${pick(oppTitles)} (${i})`,
    stageId: stage.id,
    customerId: withCustomer ? usable[i % usable.length] : undefined,
    partnerName: !withCustomer ? pick(companyNames) : undefined,
    contactName: pick(peopleNames),
    phone: `06 ${between(10, 99)} ${between(10, 99)} ${between(10, 99)} ${between(10, 99)}`,
    email: `contact${i}@exemple.ma`,
    city: pick(cityList),
    expectedRevenueCentimes: between(8, 4000) * 100000,
    probabilityBp: between(1, 9) * 1000,
    salespersonUserId: pick([st.userIds.ventes, st.userIds.rep, st.userIds.owner]),
    priority: between(0, 3),
    expectedClose: new Date(Date.now() + between(-20, 120) * 86400_000).toISOString().slice(0, 10),
    source: pick(['walk_in', 'phone', 'whatsapp', 'referral', 'tender', 'other']),
    tagIds: rnd() < 0.5 ? [pick(tagIds)] : [],
  });
  if (r) opps.push(r.id);
}
for (let i = 0; i < 6; i++) await tryOp(owner, 'opportunities.mark_won', { opportunityId: opps[i * 3] });
for (let i = 0; i < 5; i++) await tryOp(owner, 'opportunities.mark_lost', { opportunityId: opps[i * 3 + 1], lostReasonId: lostReasons[i % lostReasons.length], note: 'Le client a trouvé moins cher.' });
for (let i = 0; i < 3; i++) await tryOp(owner, 'opportunities.archive', { opportunityId: opps[30 + i], archived: true });
const oppQuote = await tryOp<{ id: string }>(owner, 'opportunities.create_quote', { clientEventId: uuid(), opportunityId: opps[0] }); // opps[0] is a won one with customer
log('opps', opps.length, 'oppQuote', JSON.stringify(oppQuote));

// ---- activities --------------------------------------------------------------------------------------------
const types = await owner.op<{ id: string; key?: string }[]>('activity_types.list', {});
const plan0 = (recordType: string, recordId: string, due: number, assigned: string, summary: string) =>
  tryOp(owner, 'activities.plan', { recordType, recordId, activityTypeId: types[0]!.id, summary, note: '', dueDate: new Date(Date.now() + due * 86400_000).toISOString().slice(0, 10), assignedUserId: assigned, clientEventId: uuid() });
for (let i = 0; i < 12; i++) await plan0('opportunity', opps[i + 5]!, between(-6, 12), pick([st.userIds.owner, st.userIds.ventes]), pick(['Rappeler pour le devis', 'Envoyer le plan', 'Visite sur site', 'Relance WhatsApp']));
for (let i = 0; i < 6; i++) await plan0('customer', usable[i]!, between(-3, 10), st.userIds.owner, 'Point commercial');
for (const ch of chains.filter((c) => c.quoteId).slice(0, 6)) await plan0('quote', ch.quoteId!, between(-2, 8), st.userIds.owner, 'Relancer le devis');

// ---- spread the dates over 6 months (trigger-free SQL, same row sets) ---------------------------------------------------
for (const ch of chains) {
  const n = ch.shift;
  const stmts: { sql: string; params?: unknown[] }[] = [];
  const iv = `${n} days`;
  if (ch.quoteId) stmts.push({ sql: `UPDATE quotes SET quote_date = quote_date - $2::interval, valid_until = valid_until - $2::interval, created_at = created_at - $2::interval WHERE id = $1`, params: [ch.quoteId, iv] });
  if (ch.orderId) stmts.push({ sql: `UPDATE sales_orders SET order_date = order_date - $2::interval, created_at = created_at - $2::interval WHERE id = $1`, params: [ch.orderId, iv] });
  if (ch.deliveryIds.length) stmts.push({ sql: `UPDATE delivery_notes SET delivery_date = delivery_date - $2::interval WHERE id = ANY($1::uuid[])`, params: [ch.deliveryIds, iv] });
  if (ch.invoiceIds.length) stmts.push({ sql: `UPDATE invoices SET invoice_date = invoice_date - $2::interval, due_date = due_date - $2::interval, delivery_date = delivery_date - $2::interval, created_at = created_at - $2::interval WHERE id = ANY($1::uuid[])`, params: [ch.invoiceIds, iv] });
  if (ch.paymentIds.length) stmts.push({ sql: `UPDATE payments SET paid_on = paid_on - $2::interval WHERE id = ANY($1::uuid[])`, params: [ch.paymentIds, iv] });
  try {
    await sqlReplica(stmts);
  } catch (e) {
    failures.push(`shift ${String(e).slice(0, 300)}`);
    break;
  }
}
// three quotes become "expired"
const sentQs = chains.filter((c) => c.kind === 'sent').slice(0, 3);
for (const c of sentQs) await sqlReplica([{ sql: `UPDATE quotes SET status = 'expired', valid_until = current_date - 10 WHERE id = $1`, params: [c.quoteId] }]).catch((e) => failures.push(`expire ${e}`));

const summary = {
  items: Object.keys(itemId).length,
  customers: customerIds.length,
  suppliers: supplierIds.length,
  chainCount: chains.length,
  oppCount: opps.length,
  usable: usable.slice(0, 6),
  holdCustomer: usable[4],
  creditCustomers: [usable[2], usable[3]],
  pendingCustomers: [...keepWaiting],
  rejectedCustomers: [...rejectIds],
  priceLists: { plRevendeurs, plGrossistes, plOld },
  zones,
  tagIds,
  lostReasons,
  stageIds: stages.map((s) => s.id),
  itemId,
  unitId,
  mainWh,
  nordWh,
  oppQuote,
  oppIds: opps.slice(0, 8),
  chains: chains.map((c) => ({ kind: c.kind, quoteId: c.quoteId, orderId: c.orderId, invoiceIds: c.invoiceIds, deliveryIds: c.deliveryIds, customerId: c.customerId })),
};
writeFileSync(STATE_FILE.replace('.json', '-seed.json'), JSON.stringify(summary, null, 1));
log('FAILURES', failures.length);
for (const f of failures.slice(0, 60)) log(' -', f);
