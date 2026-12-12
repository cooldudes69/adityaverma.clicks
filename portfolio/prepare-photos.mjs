// Turns the photographs in portfolio/originals into web-sized copies and writes portfolio/photos.json,
// which both the portfolio site and the monitor in the loft read.
//
//   node portfolio/prepare-photos.mjs
//
// Uses macOS's built-in `sips`, so it reads JPEG, PNG, HEIC, TIFF and most camera JPEGs without installing anything.
// Titles come from file names ("brooklyn-bridge_dawn.jpg" -> "Brooklyn bridge dawn"); edit them in photos.json afterwards,
// they are kept the next time this runs. Order follows file names, so prefix them (01-, 02-, ...) to choose the order.
import { execFileSync } from 'node:child_process';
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
const dims = (f) => { const o = execFileSync('sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', f], { encoding: 'utf8' }); return [+o.match(/pixelWidth: (\d+)/)[1], +o.match(/pixelHeight: (\d+)/)[1]]; };
const used = new Set(), list = [];

for (const f of files) {
  const name = basename(f, extname(f)); let slug = slugOf(name), k = 2; while (used.has(slug)) slug = slugOf(name) + '-' + k++; used.add(slug);
  const inF = join(SRC, f), lg = join(LARGE, slug + '.jpg'), th = join(THUMB, slug + '.jpg');
  const [w0, h0] = dims(inF), big = Math.max(w0, h0);
  // the large copy: at most 2400 px on the long side; the thumbnail for the sphere and the monitor: 560 px
  execFileSync('sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '82', ...(big > 2400 ? ['-Z', '2400'] : []), inF, '--out', lg], { stdio: 'ignore' });
  execFileSync('sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '76', ...(big > 560 ? ['-Z', '560'] : []), inF, '--out', th], { stdio: 'ignore' });
  const [w, h] = dims(lg), src = `photos/large/${slug}.jpg`, prev = old.get(src);
  list.push({ src, thumb: `photos/thumb/${slug}.jpg`, w, h, title: prev && prev.title ? prev.title : titleOf(name) });
  console.log(`  ${f}  ->  ${w}×${h}`);
}
writeFileSync(OUT, JSON.stringify(list, null, 2) + '\n');
console.log(`\n${list.length} photographs written to photos.json`);
