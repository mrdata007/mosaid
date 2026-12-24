// Reproducible builder for the free BTP & Marchés publics Excel & Tools Pack ZIP.
// Packages the 5 verified BTP / Marchés publics .xlsx workbooks already in landing/modeles/files/
// plus a bilingual quick-start file into landing/pack-btp/pack-marches-publics-btp-mosaid.zip.
// Usage:
//   node landing/tools/seo/modeles/build-pack-btp.mjs          (writes the ZIP)
//   node landing/tools/seo/modeles/build-pack-btp.mjs --check  (exit 1 if missing or out of date)
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { deflateRawSync } from 'node:zlib';

const root = resolve(import.meta.dirname, '../../..');
const outPath = join(root, 'pack-btp', 'pack-marches-publics-btp-mosaid.zip');

const SOURCES = [
  ['01-BPDE-et-Checklist-Marches-Publics.xlsx', 'modeles/files/modele-bpde-dossier-marches-publics.xlsx'],
  ['02-Attachement-Travaux-et-Metre.xlsx', 'modeles/files/modele-attachement-travaux.xlsx'],
  ['03-Decompte-Provisoire-Retenue-7pct.xlsx', 'modeles/files/modele-situation-travaux-decompte-btp.xlsx'],
  ['04-Revision-Prix-Index-BAT6.xlsx', 'modeles/files/modele-revision-prix-index-bat6.xlsx'],
  ['05-Feuille-Pointage-Ouvriers-Chantier.xlsx', 'modeles/files/modele-feuille-pointage-ouvriers.xlsx'],
];

const README_TXT = [
  '====================================================================',
  'MOSAID — Pack gratuit Excel & Outils : Marchés publics & BTP (Maroc)',
  '====================================================================',
  '',
  'Contenu de ce dossier (5 classeurs Excel .xlsx prêts à adapter) :',
  '  01-BPDE-et-Checklist-Marches-Publics.xlsx   Bordereau des prix (HT, TVA, TTC) + checklist dossier (décret 2-22-431)',
  '  02-Attachement-Travaux-et-Metre.xlsx        Attachement mensuel cumulé + onglet Métré (CCAG-T art. 61)',
  '  03-Decompte-Provisoire-Retenue-7pct.xlsx    Décompte provisoire cumulatif + retenue 10 % plafonnée à 7 % (CCAG-T art. 64)',
  '  04-Revision-Prix-Index-BAT6.xlsx            Formule de révision des prix BTP (index BAT6)',
  '  05-Feuille-Pointage-Ouvriers-Chantier.xlsx  Pointage journalier des ouvriers sur chantier',
  '',
  '4 calculateurs gratuits en ligne sur mosaid.ma :',
  '  - Simulateur prix de référence (décret 2-22-431) : https://mosaid.ma/outils/simulateur-prix-reference-marches-publics.html',
  '  - Calculateur retenue de garantie 7 % (CCAG-T)   : https://mosaid.ma/outils/calculateur-retenue-garantie-btp.html',
  '  - Index de révision des prix 2026 (BAT6 / TR)    : https://mosaid.ma/guides/revision-prix-marches-btp-index-bat6.html',
  '  - Calculateur devis et marge BTP                 : https://mosaid.ma/outils/calculateur-devis-marge-btp-atelier.html',
  '',
  'Essai gratuit 7 jours — Mosaid Formule Marchés (200 Crédits IA, sans carte bancaire) :',
  '  https://mosaid.ma/inscription/?formule=marches&source=pack-btp-zip',
  '',
  '--------------------------------------------------------------------',
  'محتوى الحزمة المجانية — الصفقات العمومية والبناء (المغرب) — Mosaid',
  '--------------------------------------------------------------------',
  'تضم هذه الحزمة 5 ملفات Excel جاهزة للتعديل (BPDE، كشف المنجزات، الكشف المؤقت والاقتطاع الضماني 7%، مراجعة الأثمان BAT6، ورقة حضور العمال).',
  'تجربة مجانية لمدة 7 أيام (باقة الصفقات، 200 رصيد ذكاء اصطناعي، دون بطاقة بنكية):',
  '  https://mosaid.ma/inscription/ar.html?formule=marches&source=pack-btp-zip',
  '',
  'Avertissement : modèles fournis à titre pratique avec exemples inventés. Vérifiez toujours vos montants avec votre CPS, le CCAG-Travaux et votre comptable.',
  '',
].join('\r\n');

// Standard IEEE 802.3 CRC-32 table
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  CRC_TABLE[i] = c >>> 0;
}
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// Fixed DOS date/time: 2026-12-24 00:00:00 (ensures byte-identical reproducible builds)
const DOS_TIME = 0x0000;
const DOS_DATE = ((2026 - 1980) << 9) | (12 << 5) | 24;

function buildZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const { name, data, compress } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = crc32(data);
    const body = compress ? deflateRawSync(data, { level: 9 }) : data;
    const method = compress ? 8 : 0;

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    nameBuf.copy(local, 30);

    localParts.push(local, body);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(DOS_TIME, 12);
    central.writeUInt16LE(DOS_DATE, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);
    centralParts.push(central);

    offset += local.length + body.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, end]);
}

const entries = [
  ...SOURCES.map(([destName, srcRel]) => ({
    name: `pack-marches-publics-btp-mosaid/${destName}`,
    data: readFileSync(join(root, srcRel)),
    compress: false, // .xlsx files are already ZIP-compressed
  })),
  {
    name: 'pack-marches-publics-btp-mosaid/LISEZ-MOI-Outils-En-Ligne-Mosaid.txt',
    data: Buffer.from(README_TXT, 'utf8'),
    compress: true,
  },
];

const zipBuf = buildZip(entries);
const check = process.argv.includes('--check');

if (check) {
  if (!existsSync(outPath) || !readFileSync(outPath).equals(zipBuf)) {
    console.error('STALE pack-btp/pack-marches-publics-btp-mosaid.zip — run node landing/tools/seo/modeles/build-pack-btp.mjs');
    process.exit(1);
  }
  console.log(`pack-btp ZIP up to date (${entries.length} files, ${zipBuf.length} bytes)`);
  process.exit(0);
}

mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, zipBuf);
console.log(`wrote pack-btp/pack-marches-publics-btp-mosaid.zip (${entries.length} files, ${zipBuf.length} bytes)`);
