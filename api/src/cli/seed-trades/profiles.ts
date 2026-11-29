export const trades = ['wholesaler', 'construction', 'shop', 'workshop', 'services'] as const;
export type Trade = typeof trades[number];

export const profiles = {
  wholesaler: { customers: 300, suppliers: 12, salesPerMonth: 24, typicalSale: 184_000 },
  construction: { customers: 12, suppliers: 8, salesPerMonth: 6, typicalSale: 1_450_000 },
  shop: { customers: 4, suppliers: 6, salesPerMonth: 26, typicalSale: 7_500 },
  workshop: { customers: 24, suppliers: 6, salesPerMonth: 10, typicalSale: 270_000 },
  services: { customers: 16, suppliers: 4, salesPerMonth: 8, typicalSale: 430_000 },
} satisfies Record<Trade, object>;

export const cities = ['Casablanca', 'Fès', 'Marrakech', 'Tanger', 'Agadir', 'Oujda', 'Meknès', 'Rabat'];
const firstNames = ['Imane', 'Youssef', 'Meryem', 'Anas', 'Salma', 'Mehdi', 'Hiba', 'Amine',
  'Sanae', 'Hamza', 'Kenza', 'Omar', 'Asmae', 'Ilyas', 'Ghita', 'Nabil', 'Wissal', 'Idriss', 'Rim', 'Ismail'];
const familyNames = ['Amrani', 'El Idrissi', 'Benali', 'Lahlou', 'Alaoui', 'El Fassi', 'Berrada', 'Tazi',
  'Chraibi', 'Bennani', 'Ameziane', 'Talbi', 'El Mansouri', 'Cherkaoui', 'Bakkali'];

export function parseArgs(args: readonly string[]) {
  const [value, input] = args;
  const trade = trades.find(t => t === value);
  if (args.length !== 2 || !trade || !input?.trim()) {
    throw new Error(`Usage: seed-trade <${trades.join('|')}> "<company name>"`);
  }
  const suffix = `(test ${trade})`;
  const trimmed = input.trim();
  const base = trimmed.endsWith(suffix) ? trimmed.slice(0, -suffix.length).trimEnd() : trimmed;
  const name = `${base} ${suffix}`;
  if (!base || name.length > 200 || /[\x00-\x1f\x7f]/u.test(name)) throw new Error('Invalid company name');
  return { trade, name, base };
}

// Use the same visibly fictitious numeric namespace for company and partner legal details.
export function contact(trade: Trade, serial: number) {
  // Start trade namespaces at 1000 so wholesaler serial 0 never produces the repeated-digit ICE 000000000000000 (0774).
  const digits = String(1000 * (trades.indexOf(trade) + 1) + serial).padStart(5, '0');
  const city = cities[serial % cities.length]!;
  return {
    city, phone: '+2126000' + digits, email: `${trade}-${digits}@example.invalid`,
    ice: '0000000000' + digits, tax_id: '000' + digits, address: `${serial + 1}, rue fictive du Marché, ${city}`,
  };
}

export function partnerName(trade: Trade, kind: 'customer' | 'supplier', i: number) {
  const person = firstNames[i % firstNames.length] + ' ' + familyNames[Math.floor(i / firstNames.length) % familyNames.length];
  if (kind === 'customer') return (trade === 'shop' ? 'Clientèle ' : 'Établissements ') + person;
  if (trade === 'construction' && i < 2) return ['Sous-traitance Al Massar — électricité', 'Sous-traitance Tissir — plomberie'][i]!;
  return `Fournitures ${cities[i % cities.length]} — ${person}`;
}

export interface Article { name: string; category: string; price: number; tracksLots?: boolean }

export function articles(trade: Trade): Article[] {
  switch (trade) {
    case 'wholesaler': {
      const families = ['Vis à bois', 'Vis inox', 'Goujon', 'Tige filetée', 'Cheville nylon', 'Boulon zingué', 'Rivet', 'Vis laiton'];
      const sizes = ['4 × 20', '4 × 30', '4 × 40', '5 × 25', '5 × 35', '5 × 45', '6 × 30', '6 × 40', '6 × 60', '8 × 60'];
      const packs = [10, 20, 25, 40, 50, 75, 100, 150, 200, 250];
      return families.flatMap((family, f) => sizes.flatMap((size, s) => packs.map(pack => ({
        name: `${family} ${size} mm — boîte de ${pack}`, category: family, price: pack * (42 + f * 17 + s * 7),
      }))));
    }
    case 'shop': {
      const garments = ['Tunique', 'Gilet', 'Pull', 'Polo', 'Chemise', 'T-shirt', 'Veste', 'Sweat'];
      const colours = ['sable', 'écru', 'bleu', 'vert', 'noir', 'gris', 'indigo', 'ocre', 'bordeaux', 'blanc'];
      return garments.flatMap((garment, g) => colours.flatMap(colour => ['XS', 'S', 'M', 'L', 'XL'].map(size => ({
        name: `${garment} ${colour} — ${size}`, category: garment, price: [18_000, 14_000, 16_500, 9_000, 13_000, 6_500, 28_000, 12_000][g]!,
      }))));
    }
    case 'construction':
      return [
        { name: 'Ciment CPJ 45 — sac de 50 kg', category: 'Gros œuvre', price: 8_500 },
        { name: 'Tube PVC 100 mm', category: 'Plomberie', price: 6_400 },
        { name: 'Carreau de sol 60 × 60 — carton', category: 'Revêtements', price: 16_500 },
        { name: 'Gaine électrique — rouleau', category: 'Électricité', price: 23_000 },
      ];
    case 'workshop':
      return [
        { name: 'Panneau chêne 18 mm', category: 'Bois', price: 48_000, tracksLots: true },
        { name: 'Vernis mat — bidon de 5 L', category: 'Finition', price: 36_000, tracksLots: true },
        { name: 'Table basse en chêne', category: 'Mobilier', price: 145_000 },
      ];
    case 'services': return [];
  }
}
