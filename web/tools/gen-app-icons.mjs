// One-off generator for web/public app icons from the brand kit (brand/logo/mosaid_app_icon.svg).
// Not part of the build. Needs sharp and png-to-ico, which are NOT app dependencies:
//   mkdir /tmp/icons && cd /tmp/icons && npm i sharp png-to-ico && node <repo>/web/tools/gen-app-icons.mjs
// (run it from that folder: the packages are looked up from the current directory).
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(process.cwd() + '/');
const sharp = require('sharp');
const pngToIco = (m => m.default ?? m)(require('png-to-ico'));
const root = fileURLToPath(new URL('../../', import.meta.url));
const brand = (f) => readFileSync(root + 'brand/logo/' + f);
const out = (f, b) => writeFileSync(root + 'web/public/' + f, b);

const official = brand('mosaid_app_icon.svg').toString();
// Full-bleed square (no rounded corners, no transparency): iOS and Android apply their own mask.
// The logo is 60% wide and about 43% tall, centred: well inside the 80% maskable safe zone.
const fullBleed = official.replace(/rx="[\d.]+"/, 'rx="0"');
const raster = (svg, size) => sharp(Buffer.from(svg), { density: 384 }).resize(size, size);

out('apple-touch-icon.png', await raster(fullBleed, 180).flatten({ background: '#3B2BF5' }).png().toBuffer());
out('icon-maskable-512.png', await raster(fullBleed, 512).flatten({ background: '#3B2BF5' }).png().toBuffer());
out('icon-192.png', await raster(official, 192).png().toBuffer());
out('icon-512.png', await raster(official, 512).png().toBuffer());
out('favicon-32.png', brand('favicon_32.png'));
out('favicon-16.png', brand('favicon_16.png'));
out('favicon.ico', await pngToIco([brand('favicon_16.png'), brand('favicon_32.png'), brand('favicon_48.png')]));
