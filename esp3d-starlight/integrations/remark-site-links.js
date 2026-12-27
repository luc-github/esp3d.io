import fs from 'node:fs';
import path from 'node:path';
import { slug } from 'github-slugger';
import { visit } from 'unist-util-visit';

/**
 * Keeps the reader on the site, in the reader's language:
 *
 * 1. a GitHub link to an ESP3D-X document that is also a site page
 *    (list: `esp3dx-doc-pages.json`) becomes a link to that page;
 * 2. in a translated page (`src/content/docs/<locale>/…`), a link to an English
 *    page (`/esp3d-x/…`) gets the locale prefix (`/fr/esp3d-x/…`). A page that is
 *    not translated yet is still served there by Starlight, in English.
 *
 * Only links to existing pages are changed: images, files and redirects are kept.
 * Must run after `remark-relative-md-links.js`.
 */
export default function remarkSiteLinks({ docsDir, localeKeys, githubPages, githubBase, siteBase }) {
  const root = path.resolve(docsDir);

  // URLs of the English pages, same id rule as the content loader.
  const pages = new Set();
  const walk = (dir, segments) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (segments.length === 0 && localeKeys.includes(entry.name)) continue;
        walk(path.join(dir, entry.name), [...segments, slug(entry.name)]);
      } else if (/\.mdx?$/i.test(entry.name)) {
        const name = slug(entry.name.replace(/\.mdx?$/i, ''));
        const parts = name === 'index' ? segments : [...segments, name];
        pages.add('/' + parts.map((s) => s + '/').join(''));
      }
    }
  };
  walk(root, []);

  const localize = (url, locale) => {
    const github = url.startsWith(githubBase) && url.slice(githubBase.length).match(/^([^?#]+)(\?[^#]*)?(#.*)?$/);
    if (github) {
      let page;
      try {
        page = githubPages[decodeURIComponent(github[1])];
      } catch {
        return url;
      }
      if (!page) return url;
      // `#L12` line anchors only exist on GitHub.
      const hash = github[3] && !/^#L\d+/.test(github[3]) ? github[3] : '';
      url = siteBase + page + '/' + hash;
    }
    if (!locale || !url.startsWith('/') || url.startsWith('//')) return url;
    const [, pathname, suffix] = url.match(/^([^?#]*)(.*)$/s);
    const key = pathname.toLowerCase().replace(/index\.html$/, '').replace(/\/?$/, '/');
    return pages.has(key) ? `/${locale}${key}${suffix}` : url;
  };

  return (tree, file) => {
    const source = file.path || file.history?.[0];
    if (!source) return;
    const first = path.relative(root, path.resolve(source)).split(path.sep)[0];
    const locale = localeKeys.includes(first) ? first : undefined;

    visit(tree, (node) => {
      if (node.type === 'link' || node.type === 'definition') {
        node.url = localize(node.url, locale);
      } else if (node.type === 'html') {
        node.value = node.value.replace(
          /(<a\s[^>]*?\bhref=)(["'])(.*?)\2/gi,
          (_, start, quote, url) => start + quote + localize(url, locale) + quote
        );
      } else if (node.type === 'mdxJsxFlowElement' || node.type === 'mdxJsxTextElement') {
        for (const attribute of node.attributes) {
          if (attribute.name === 'href' && typeof attribute.value === 'string') {
            attribute.value = localize(attribute.value, locale);
          }
        }
      }
    });
  };
}
