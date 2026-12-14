import fs from 'node:fs';
import path from 'node:path';
import { slug } from 'github-slugger';
import { visit } from 'unist-util-visit';

/**
 * Rewrites relative links to `.md` / `.mdx` files (e.g. `[x](guide_debugging.md#part)`)
 * into the site URL of the target page (`/esp3d-x/version_2x/.../guide_debugging/#part`).
 *
 * Pages copied from project repositories (ESP3D-X codewiki, notifications pages)
 * keep GitHub-style relative links; Starlight does not rewrite them, so the browser
 * resolves them against the page URL and gets a 404.
 *
 * Only links whose target file exists under `src/content/docs/` are rewritten;
 * the URL follows the content loader id rule (github-slugger on each path segment,
 * trailing `index` dropped). Pages with a front matter `slug` are not handled
 * (none use one).
 */
export default function remarkRelativeMdLinks({ docsDir }) {
  const root = path.resolve(docsDir);

  return (tree, file) => {
    const source = file.path || file.history?.[0];
    if (!source) return;
    const sourceDir = path.dirname(path.resolve(source));
    if (!sourceDir.startsWith(root)) return;

    const rewrite = (node) => {
      const url = node.url;
      if (!url || /^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith('/') || url.startsWith('#')) return;
      const match = url.match(/^([^?#]+\.mdx?)([?#].*)?$/i);
      if (!match) return;

      let target;
      try {
        target = path.resolve(sourceDir, decodeURI(match[1]));
      } catch {
        return;
      }
      if (!target.startsWith(root)) return;
      if (!fs.existsSync(target)) {
        // Pages converted to MDX keep links to the old `.md` name (and the reverse).
        const other = /\.md$/i.test(target) ? target + 'x' : target.slice(0, -1);
        if (!fs.existsSync(other)) return;
        target = other;
      }

      const segments = path
        .relative(root, target)
        .replace(/\.mdx?$/i, '')
        .split(path.sep)
        .map((s) => slug(s));
      if (segments[segments.length - 1] === 'index') segments.pop();

      node.url = '/' + segments.map((s) => s + '/').join('') + (match[2] || '');
    };

    visit(tree, 'link', rewrite);
    visit(tree, 'definition', rewrite);
  };
}
