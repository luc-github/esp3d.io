import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { toHtml } from 'hast-util-to-html';
import { SKIP, visit } from 'unist-util-visit';

/**
 * Keeps the big inline SVGs (Mermaid diagrams) of the `.md` pages out of Astro's content store.
 *
 * Why: Astro writes the rendered HTML of every `.md` page of every language into ONE JSON string
 * (data-store.json). Node cannot hold a string over ~536 million characters: with the 7th language
 * the build stopped with "Invalid string length", and the diagrams were 76% of that file.
 *
 * Each SVG goes to `.cache/svg-store/<hash>.svg` and the page keeps a short placeholder;
 * src/components/MarkdownContent.astro puts the SVG back, so the published HTML is the same.
 * `.mdx` pages are not stored rendered: they are left alone.
 */

// From the project root: this file is also bundled with the pages, where import.meta.url changes.
const STORE_DIR = join(process.cwd(), '.cache', 'svg-store');
const ID_FILE = join(STORE_DIR, 'id');
const MIN_LENGTH = 2000; // icons stay inline
const PLACEHOLDER = /<svg-store key="([0-9a-f]{64})"><\/svg-store>/g;

/**
 * Identity of the store folder, passed as a plugin option: it is part of the Astro config, so Astro
 * renders every page again when the folder was deleted, instead of reusing orphan placeholders.
 */
export function storeId() {
  mkdirSync(STORE_DIR, { recursive: true });
  if (!existsSync(ID_FILE)) writeFileSync(ID_FILE, randomUUID());
  return readFileSync(ID_FILE, 'utf8');
}

export default function rehypeSvgStore() {
  return (tree, file) => {
    if (!file.path || !file.path.endsWith('.md')) return;
    visit(tree, 'element', (node, index, parent) => {
      if (node.tagName !== 'svg' || index === undefined || !parent) return;
      const svg = toHtml(node, { allowDangerousHtml: true });
      if (svg.length >= MIN_LENGTH) {
        const key = createHash('sha256').update(svg).digest('hex');
        const target = join(STORE_DIR, `${key}.svg`);
        if (!existsSync(target)) writeFileSync(target, svg);
        parent.children[index] = { type: 'element', tagName: 'svg-store', properties: { key }, children: [] };
      }
      return SKIP;
    });
  };
}

/** Puts the stored SVGs back into the HTML of a page. */
export function restoreSvgs(html) {
  return html.replace(PLACEHOLDER, (_, key) => readFileSync(join(STORE_DIR, `${key}.svg`), 'utf8'));
}
