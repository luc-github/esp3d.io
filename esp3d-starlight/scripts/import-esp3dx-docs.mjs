/**
 * Copies the ESP3D-X documents listed in `integrations/esp3dx-doc-pages.json`
 * to site pages (`ESP3D-X/Version_2X/documentation/reference-docs/`).
 *
 * Usage: node scripts/import-esp3dx-docs.mjs [ESP3D-X checkout]
 * Default checkout: ../../ESP3D-X (next to the esp3d.io repository).
 * To update a page, change the source document, then run this script again.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const site = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repo = path.resolve(process.argv[2] || path.join(site, '../../ESP3D-X'));
const version = path.join(site, 'src/content/docs/ESP3D-X/Version_2X');
const outDir = path.join(version, 'documentation/reference-docs');
const GITHUB = 'https://github.com/luc-github/ESP3D-X/blob/main/';
const MASTERS = 'https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/';
const pages = JSON.parse(fs.readFileSync(path.join(site, 'integrations/esp3dx-doc-pages.json'), 'utf8'));

// file name -> path in the repository, for links written with a wrong folder
const byName = new Map();
for (const entry of fs.readdirSync(path.join(repo, 'docs'), { recursive: true })) {
  const file = 'docs/' + entry.replaceAll('\\', '/');
  if (file.endsWith('.md') && !file.startsWith('docs/archives/')) byName.set(path.posix.basename(file), file);
}

function convertLink(source, text, url) {
  if (/^([a-z][a-z0-9+.-]*:|#)/i.test(url)) return `[${text}](${url})`;
  const [, rel, hash] = url.match(/^([^#]*)(#.*)?$/);
  let target = path.posix.normalize(path.posix.join(path.posix.dirname(source), decodeURI(rel)));
  if (!fs.existsSync(path.join(repo, target))) target = byName.get(path.posix.basename(target));
  if (!target) {
    console.warn(`  ${source}: no target for ${url}, link removed`);
    return text;
  }
  const suffix = hash || '';
  if (pages[target]) return `[${text}](${pages[target]}.md${suffix})`;
  if (target.startsWith('docs/codewiki/')) {
    const name = path.posix.basename(target);
    if (fs.existsSync(path.join(version, 'documentation/codewiki', name))) return `[${text}](../codewiki/${name}${suffix})`;
  }
  if (target.startsWith('docs/shared/')) {
    const master = target.slice('docs/shared/'.length);
    if (fs.existsSync(path.join(site, 'docs', master))) return `[${text}](${MASTERS}${encodeURI(master)}${suffix})`;
  }
  return `[${text}](${GITHUB}${encodeURI(target)}${suffix})`;
}

fs.mkdirSync(outDir, { recursive: true });
for (const [source, page] of Object.entries(pages)) {
  let text = fs.readFileSync(path.join(repo, source), 'utf8').replace(/\r\n/g, '\n');
  // Marks of the UI resources kit (package_user_resources_kit.py): only the marks go.
  text = text.replace(/^<!-- \/?kit:.*? -->\n/gm, '');
  const title = text.match(/^# (.+)\n/);
  text = text.slice(title[0].length).replace(/^\n+/, '');
  // Links outside code blocks.
  text = text
    .split(/(^```[\s\S]*?^```)/m)
    .map((part, i) => (i % 2 ? part : part.replace(/\[([^\]\n]*)\]\((?:<([^>]+)>|([^)\s]+))\)/g, (_, t, a, b) => convertLink(source, t, a || b))))
    .join('');
  fs.writeFileSync(path.join(outDir, `${page}.md`), `---\ntitle: ${JSON.stringify(title[1].trim())}\n---\n\n${text}`);
  console.log(`${source} -> ${page}.md`);
}
