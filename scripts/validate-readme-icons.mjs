#!/usr/bin/env node
/** Validate README images, local SVG assets, and optionally remote Shields badges.
 * Usage: node scripts/validate-readme-icons.mjs [--check-external]
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { resolve, relative, sep, extname } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const readme = readFileSync(resolve(root, 'README.md'), 'utf8');
const externalCheck = process.argv.includes('--check-external');
const issues = [];
const images = [];
const htmlImage = /<img\b([^>]*?)\/?\s*>/gis;
const attribute = /([\w:-]+)\s*=\s*(["'])(.*?)\2/gs;
const markdownImage = /!\[([^\]]*)\]\(([^ )]+)(?:\s+[^)]*)?\)/g;

function lineAt(offset) { return readme.slice(0, offset).split('\n').length; }
function report(message) { issues.push(message); }
function walk(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = resolve(directory, entry.name);
    return entry.isDirectory() ? walk(path) : [path];
  });
}
function exactPath(source) {
  let current = root;
  let exact = true;
  for (const piece of source.split(/[\\/]/)) {
    if (!piece || piece === '.') continue;
    if (piece === '..') { current = resolve(current, '..'); continue; }
    if (!existsSync(current) || !statSync(current).isDirectory()) return [null, false];
    const actual = readdirSync(current).find((name) => name.toLocaleLowerCase() === piece.toLocaleLowerCase());
    if (!actual) return [null, false];
    exact &&= actual === piece;
    current = resolve(current, actual);
  }
  return [current, exact];
}
function svgError(path) {
  const svg = readFileSync(path, 'utf8').trim();
  if (!/^<svg\b/i.test(svg) || !/<\/svg>\s*$/i.test(svg)) return 'XML/SVG inválido o sin raíz <svg>';
  if (!/\bviewBox\s*=|\bwidth\s*=.+\bheight\s*=/i.test(svg)) return 'sin dimensiones ni viewBox';
  const tags = [...svg.matchAll(/<\/?([\w:-]+)\b[^>]*>/g)].map((match) => match[1].toLowerCase());
  if (!tags.some((tag) => ['path', 'circle', 'ellipse', 'polygon', 'polyline', 'line', 'image', 'use', 'text'].includes(tag))) return 'sin elementos gráficos visibles';
  return null;
}

for (const match of readme.matchAll(htmlImage)) {
  const attrs = Object.fromEntries([...match[1].matchAll(attribute)].map((item) => [item[1].toLowerCase(), item[3]]));
  if (!attrs.src) { report(`<img> sin src en L${lineAt(match.index)}`); continue; }
  if (!attrs.alt?.trim()) report(`imagen sin alt descriptivo en L${lineAt(match.index)}: ${attrs.src}`);
  images.push({ source: attrs.src, line: lineAt(match.index) });
}
for (const match of readme.matchAll(markdownImage)) images.push({ source: match[2], line: lineAt(match.index) });

for (const { source, line } of images) {
  if (/^https?:\/\//i.test(source)) continue;
  const [path, exact] = exactPath(source);
  if (!path || !existsSync(path)) { report(`L${line}: recurso local inexistente: ${source}`); continue; }
  if (!exact) report(`L${line}: ruta no respeta mayúsculas/minúsculas: ${source}`);
  if (extname(path).toLowerCase() === '.svg' && svgError(path)) report(`L${line}: ${source}: ${svgError(path)}`);
}

const assets = resolve(root, 'assets');
const svgFiles = walk(assets).filter((path) => extname(path).toLowerCase() === '.svg');
const byHash = new Map();
for (const path of svgFiles) {
  if (svgError(path)) report(`${relative(root, path)}: ${svgError(path)}`);
  const hash = createHash('sha256').update(readFileSync(path)).digest('hex');
  byHash.set(hash, [...(byHash.get(hash) ?? []), path]);
}
for (const paths of byHash.values()) if (paths.length > 1) report(`SVG duplicado: ${paths.map((path) => relative(root, path)).join(', ')}`);

let checked = 0;
if (externalCheck) {
  const urls = [...new Set(images.map(({ source }) => source).filter((source) => /^https?:\/\//i.test(source)))].sort();
  checked = urls.length;
  await Promise.all(urls.map(async (source) => {
    try {
      const response = await fetch(source, { headers: { 'User-Agent': 'README-icon-validator/1.0' }, signal: AbortSignal.timeout(20000) });
      const type = response.headers.get('content-type') ?? '';
      const body = await response.text();
      if (!response.ok) report(`externo ${source}: HTTP ${response.status}`);
      else if (!type.startsWith('image/')) report(`externo ${source}: Content-Type no es imagen (${type})`);
      else if (source.includes('img.shields.io') && (!/<image\s/i.test(body) || !/data:image\/svg\+xml/i.test(body) || /invalid logo/i.test(body))) report(`externo ${source}: badge Shields sin icono válido`);
    } catch (error) { report(`externo ${source}: no responde (${error.message})`); }
  }));
}
console.log(`Imágenes en README: ${images.length}`);
console.log(`Badges Shields: ${images.filter(({ source }) => source.includes('img.shields.io')).length}`);
console.log(`SVG locales analizados: ${svgFiles.length}`);
console.log(`URLs externas comprobadas: ${checked}`);
if (issues.length) { console.log(`FALLOS:\n${issues.map((message) => `- ${message}`).join('\n')}`); process.exitCode = 1; }
else console.log('OK: referencias, atributos alt, SVG y badges comprobados.');
