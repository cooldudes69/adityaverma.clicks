// Turns the photographs in portfolio/originals into web-sized copies and writes portfolio/photos.json,
// which both the portfolio site and the monitor in the loft read.
//
//   npm install        (once)
//   npm run photos
//
// Uses sharp, so it runs on Windows, macOS and Linux. Reads JPEG, PNG, TIFF, WebP and HEIC/HEIF.
// Titles come from file names ("brooklyn-bridge_dawn.jpg" -> "Brooklyn bridge dawn"); edit them in photos.json afterwards,
// they are kept the next time this runs. Order follows file names, so prefix them (01-, 02-, ...) to choose the order.
import sharp from 'sharp';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const SRC = join(here, 'originals'), LARGE = join(here, 'photos', 'large'), THUMB = join(here, 'photos', 'thumb'), OUT = join(here, 'photos.json');
const EXT = new Set(['.jpg', '.jpeg', '.png', '.heic', '.heif', '.tif', '.tiff', '.webp']);
[LARGE, THUMB].forEach((d) => mkdirSync(d, { recursive: true }));

const old = new Map();
if (existsSync(OUT)) { try { for (const p of JSON.parse(readFileSync(OUT, 'utf8'))) old.set(p.src, p); } catch {} }

const files = existsSync(SRC) ? readdirSync(SRC).filter((f) => EXT.has(extname(f).toLowerCase()) && !f.startsWith('.')).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })) : [];
if (!files.length) { console.log(`No photographs found in ${SRC}. Put your photos there and run this again.`); process.exit(0); }

const slugOf = (name) => name.normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/\s+/g, '-').toLowerCase() || 'photo';
const titleOf = (name) => { const t = name.replace(/^\d+[\s._-]*/, '').replace(/[-_]+/g, ' ').trim(); return t ? t[0].toUpperCase() + t.slice(1) : name; };
// rotate() applies the camera's EXIF orientation; never enlarges small images
const resize = (inF, outF, max, quality) => sharp(inF).rotate()
  .resize({ width: max, height: max, fit: 'inside', withoutEnlargement: true })
  .jpeg({ quality, mozjpeg: true }).toFile(outF);
const used = new Set(), list = [];

for (const f of files) {
  const name = basename(f, extname(f)); let slug = slugOf(name), k = 2; while (used.has(slug)) slug = slugOf(name) + '-' + k++; used.add(slug);
  const inF = join(SRC, f), lg = join(LARGE, slug + '.jpg'), th = join(THUMB, slug + '.jpg');
  try {
    // the large copy: at most 2400 px on the long side; the thumbnail for the sphere and the monitor: 560 px
    const { width: w, height: h } = await resize(inF, lg, 2400, 82);
    await resize(inF, th, 560, 76);
    const src = `photos/large/${slug}.jpg`, prev = old.get(src);
    list.push({ src, thumb: `photos/thumb/${slug}.jpg`, w, h, title: prev && prev.title ? prev.title : titleOf(name) });
    console.log(`  ${f}  ->  ${w}×${h}`);
  } catch (e) {
    console.log(`  ${f}  SKIPPED (${e.message.split('\n')[0]}). Export it as JPEG and run again.`);
  }
}
writeFileSync(OUT, JSON.stringify(list, null, 2) + '\n');
console.log(`\n${list.length} photographs written to photos.json`);
