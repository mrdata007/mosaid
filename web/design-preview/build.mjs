// Run from web/: node design-preview/build.mjs OUTPUT_FOLDER
// The result opens from disk. Optional reviewed live screenshots sit under live/APP/ACTION.png.
import { readFile, writeFile, mkdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { products } from './products.mjs';
import { modules } from './modules.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.dirname(here);
if (!process.argv[2]) throw new Error('Pass the output folder for the standalone review.');
const output = path.resolve(process.argv[2]);
const reports = await stat(path.join(output, 'live')).then((s) => s.isDirectory(), (error) => {
  if (error.code === 'ENOENT') return false;
  throw error;
});
const portableImages = new Map();
const read = (name) => readFile(path.join(root, name), 'utf8');
const bundles = new Map();
async function label(key) {
  const [ns, name] = key.split(':');
  if (!bundles.has(ns)) bundles.set(ns, await Promise.all(['fr', 'ar'].map(async (lang) => JSON.parse(await read(`src/i18n/${lang}/${ns}.json`)))));
  return bundles
    .get(ns)
    .map((bundle) => {
      const text = name.split('.').reduce((obj, part) => obj?.[part], bundle);
      if (typeof text !== 'string') throw new Error('Missing review translation for ' + key);
      return text;
    })
    .join('|');
}
const vite = await createServer({ root, server: { middlewareMode: true, hmr: false }, optimizeDeps: { noDiscovery: true }, appType: 'custom' });
const gallery = [];
try {
  const { APPS, visibleMenu } = await vite.ssrLoadModule('/src/apps/registry.ts');
  const { PERMISSION_CODES } = await vite.ssrLoadModule('/src/apps/permissions.ts');
  const { CATALOGUE_TILES } = await vite.ssrLoadModule('/src/apps/catalogue.ts');
  const walk = (nodes) => nodes.flatMap((n) => [n, ...walk(n.children ?? [])]);
  for (const app of APPS) {
    const entries = [];
    const all = walk(app.menu);
    const visible = new Set(walk(visibleMenu(app, new Set(PERMISSION_CODES))).map((n) => n.action));
    async function entry(id, key, mock) {
      const asset = `live/${app.id}/${id}.png`;
      const sample = mock ? modules[id] : undefined;
      if (mock && !sample) throw new Error('Missing design for ' + app.id + '/' + id);
      let image;
      if (reports && !mock) {
        const png = await readFile(path.join(output, asset));
        portableImages.set(asset, 'data:image/png;base64,' + png.toString('base64'));
        image = asset;
      }
      const views = !mock && app.actions[id]?.views.length > 1
        ? await Promise.all(app.actions[id].views.map(async (view) => ({ id: view, title: await label('shell:views.' + view) })))
        : undefined;
      entries.push({ id, title: await label(key), live: !mock, image, sample, views });
    }
    for (const [id, action] of Object.entries(app.actions)) {
      const mock = all.some((n) => n.action === id) && !visible.has(id);
      await entry(id, action.titleKey, mock);
    }
    for (const item of all.filter((n) => n.drop)) await entry(item.id, item.labelKey, true);
    gallery.push({ id: app.id, title: await label(app.nameKey), entries });
  }
  for (const tile of CATALOGUE_TILES.filter((t) => !APPS.some((a) => a.id === t.id))) {
    const sample = products[tile.id];
    if (!sample) throw new Error('Missing product ' + tile.id);
    const title = await label(tile.labelKey);
    gallery.push({ id: tile.id, title, entries: [{ id: 'overview', title, live: false, sample }] });
  }
} finally {
  await vite.close();
}

const assets = (await Promise.all(['src/assets/app-symbols.svg', 'design-preview/product-symbols.svg'].map(read)))
  .map((svg) => svg.slice(svg.indexOf('>') + 1, svg.lastIndexOf('</svg>')))
  .join('\n');
const customerStyles = await Promise.all(['src/styles/customer.css', 'src/styles/customer-buttons.css'].map(read));
const tokens = customerStyles.join('\n').match(/html\[data-customer\](?:\[data-theme='dark'\])?\s*\{[^}]+\}/g).join('\n');
const font = (await readFile(path.join(root, 'src/assets/archivo-latin-var.woff2'))).toString('base64');
const arabicFont = (
  await readFile(path.join(root, 'node_modules/@fontsource/ibm-plex-sans-arabic/files/ibm-plex-sans-arabic-arabic-400-normal.woff2'))
).toString('base64');
const logo = (await read('src/assets/mosaid-logo.svg')).trim();
const css = await read('design-preview/review.css');
const script = await read('design-preview/review.js');
const serialize = (entries, replacer) => JSON.stringify(entries, replacer).replaceAll('<', '\\u003c');
await mkdir(output, { recursive: true });
function documentFor(data, download = '') {
  return `<!doctype html><html lang="fr" data-customer><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Mosaid · ERP</title><style>@font-face{font-family:Archivo;src:url(data:font/woff2;base64,${font});font-weight:100 900}@font-face{font-family:PlexArabic;src:url(data:font/woff2;base64,${arabicFont})}${tokens}\n${css}</style><svg class="symbols" aria-hidden="true" xmlns="http://www.w3.org/2000/svg">${assets}</svg><template id="brand-art">${logo}</template><div id="review"${download}></div><noscript>Ouvrez cette galerie dans un navigateur avec JavaScript activé. · لعرض المعرض، افتحه في متصفح يدعم جافاسكريبت.</noscript><script type="application/json" id="catalogue">${data}</script><script>${script}</script></html>`;
}
const portableName = 'Mosaid-screen-gallery.html';
if (reports) {
  const data = serialize(gallery, (key, value) => key === 'image' ? portableImages.get(value) : value);
  await writeFile(path.join(output, portableName), documentFor(data));
}
await writeFile(path.join(output, 'index.html'), documentFor(serialize(gallery), reports ? ` data-download="${portableName}"` : ''));
console.log(gallery.length + ' apps, ' + gallery.flatMap((a) => a.entries).length + ' screens in ' + output);
