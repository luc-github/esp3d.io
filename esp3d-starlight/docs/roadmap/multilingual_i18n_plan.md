# Multilingual site (Starlight i18n) — Migration plan

Dec 12, 2026 · @Luc LEBOSSE

**Status (2027-01-01):** in progress, step 5 (rollout). Steps 1–2 done; 5 of the 12 languages delivered: `fr`, `zh-tw`, `zh-cn`, `es`, `it`. Remaining languages: `de`, `pt`, `nl`, `ru`, `ja`, `th`, `ko`. Remaining pages: 14 in each of `fr`, `zh-cn`, `zh-tw` (see Step 3). Content links are solved at build time by `integrations/remark-site-links.js` (see Solved items). Owner: esp3d.io (site-internal plan, no copies to other projects).
This document is the reference between sessions: update the **Progress log** at the bottom as work happens, and the map row in `docs/README.md` when the status changes.

## Goal

Add 12 languages to esp3d.io (English today): French, German, Spanish, Italian, Portuguese, Dutch, Russian, Chinese (Simplified and Traditional), Japanese, Thai, Korean — 13 locales in total.

Stack: Astro 6 + Starlight 0.38 (`@astrojs/starlight` 0.38.3), theme `starlight-theme-galaxy` 0.8. All facts below were verified in the installed packages on 2026-12-12; re-verify after a Starlight upgrade.

## Decisions taken (2026-12-12)

1. **URL structure:** `defaultLocale: 'root'` — English stays at the root (`/esp3d/...`, existing URLs unchanged, no redirects), other languages under a prefix (`/fr/`, `/de/`, `/zh-cn/`, ...). The alternative (everything under a prefix, `/en/` included) would break the ~919 existing URLs.
2. **Language selection:** the URL is the single source of truth (static site, no cookie/localStorage). Starlight's automatic header selector lists all locales and links to the equivalent page of each (`localizedUrl`). No `Accept-Language` redirect (no server to negotiate; bad for SEO). **No localStorage pre-selection of the selector**: a selector showing a language other than the one displayed is misleading — rejected. An optional explicit suggestion link ("This page exists in French →") remains possible later; it navigates, so it applies what it shows.
3. **Partial translation is viable from day one:** Starlight generates fallback routes automatically (see Verified facts), so untranslated pages are served in English under the locale prefix with a "not translated" notice. No need to translate everything before launching.
4. **Document placement:** `docs/roadmap/` + a map row in `docs/README.md` (maintainer's choice, 2026-12-12).

## Decisions taken (2026-12-13, D1–D5)

| # | Decision |
|---|---|
| D1 | **One language first, as a POC.** No bulk translation before the POC proves the pipeline (config, components, build, fallback, selector). |
| D2 | **Automatic translation first**; corrections come from the community afterwards. |
| D3 | **Order: `fr` first, then Chinese (`zh-cn`/`zh-tw`), then batches** of the remaining locales. Actual order so far: `fr`, `zh-tw`, `zh-cn`, `es`, `it`. |
| D4 | **Chinese URL keys: `zh-cn` / `zh-tw`** (with `lang: zh-CN` / `zh-TW`). |
| D5 | **Pagefind: verify first, decide after.** Checked in `dist/` on 2027-01-01: one index per language, so results are not mixed (see Verified facts). Plus a workflow requirement: **a per-language file listing the pages to translate**, so translations run language by language, step by step, with progress tracking — and the translation context is kept small: split by sections then sub-sections, never send a whole language in one block. |

## Verified facts (Starlight 0.38.3, 2026-12-12)

Paths are relative to `node_modules/@astrojs/starlight/` unless stated otherwise.

| Fact | Where |
|---|---|
| Built-in UI translations exist for **all 12** requested languages (search, prev/next, 404, "untranslated content" notice, Pagefind UI, Expressive Code...) | `translations/{fr,de,es,it,pt,nl,ru,zh-CN,zh-TW,ja,th,ko}.json` |
| **Fallback routing:** in multilingual mode every default-locale page gets a route under every locale prefix; untranslated pages render the English entry with a notice | `utils/routing/index.ts` (`getRoutes`), `components/FallbackContentNotice.astro`, key `i18n.untranslatedContent` |
| **One sidebar config works for all locales:** manual `link:` items get the current locale injected automatically; each item supports `translations: { <lang>: label }`; `autogenerate` sections take the locale pages' `title`/`sidebar.label` frontmatter | `schemas/sidebar.ts`, `utils/navigation.ts` (`linkFromSidebarLinkItem`, `getIntermediateSidebarFromConfig`) |
| **Language selector** appears automatically when multilingual (header + mobile menu footer); options link to the equivalent page of each locale; `selected` always reflects the rendered locale (even after bfcache restore) | `components/LanguageSelect.astro`, `components/MobileMenuFooter.astro`, `utils/localizedUrl.ts`, `components/Page.astro` (`<html lang dir>`) |
| **Sitemap hreflang is automatic** (Starlight wraps `@astrojs/sitemap` with the i18n option) | `integrations/sitemap.ts` |
| `title`/`description` accept a per-language object (`title: { en: ..., fr: ... }`) | `utils/user-config.ts`, `utils/routing/data.ts` (`getSiteTitle`) |
| Theme galaxy is i18n-aware: `GalaxyHeader` wraps the default Header (which contains `LanguageSelect`) and handles localized home pages | `starlight-theme-galaxy/src/overrides/GalaxyHeader.astro` |
| **Pagefind builds one index per language** (corrected 2027-01-01; this row used to say one mixed index). `dist/pagefind/pagefind-entry.json` lists `en`, `fr`, `zh-tw`, `zh-cn`, `es`, `it` with 932 pages each. Untranslated pages are indexed in English under their locale | `integrations/pagefind.ts`, `dist/pagefind/pagefind-entry.json` |

## Current site state (2027-01-01)

| Locale | Translated files | Committed | Missing |
|---|---|---|---|
| `fr` | 919 / 933 | 2026-12-18 (`5391ce4e`) | 14 |
| `zh-tw` | 919 / 933 | 2026-12-22 (`68c82ad1`) | 14 |
| `zh-cn` | 919 / 933 | 2026-12-25 (`ad0fa1ec`) | 14 |
| `es` | 933 / 933 | 2026-12-28 (`fff7640b`) | 0 |
| `it` | 933 / 933 | 2026-12-31 (`4debdc6b`) | 0 |

- English tree: 933 files, 932 published pages (`ESP3D/version-3x/partitions/index.mdx` is a draft).
- Full build of 2026-12-31 (6 locales): 5594 HTML files = 932 × 6, plus the 404 page and one redirect.

## Site state before the migration (2026-12-12)

- 919 `.md`/`.mdx` files under `src/content/docs/` (a build reports 889 pages — the quick "nothing dropped" check).
- Sidebar: written by hand in `astro.config.mjs` (~600 lines, ~40 unique labels), some folders `autogenerate`d.
- Custom components: `Sidebar`, `PageSidebar`, `PageTitle`, `Pagination`, `Footer`, `Banner`, `MarkdownContent` (overrides) + `AutoSubpagesList`, `SubpagesTree`, `InfoPanel`, `Mermaid`, `AdSense`, `PayPalDonate` (helpers).
- ~1500 mermaid diagrams, rendered at build time with an on-disk cache in `.cache/mermaid/` (sha256 of mermaid version + source). **Never delete the cache** (full re-render = tens of minutes in headless Chromium).
- Images: 152 files reference absolute `/img/...` (from `public/`, locale-independent); 58 files use relative `./x.png` co-located references; 252 image files (68 MB) under `src/content/docs/`.
- Build: ~78 s for 889 pages with a warm mermaid cache (`build-log.txt`).
- `patches/`: patch-package patch of Starlight `utils/navigation.ts` (a folder holding only `index` shows as one link); the patched version already handles locales; re-check on Starlight upgrades.

## Steps

### Step 1 — Configuration (`astro.config.mjs`)

1. Add to the `starlight({...})` options:

   ```js
   defaultLocale: 'root',
   locales: {
     root: { label: 'English', lang: 'en' },
     fr: { label: 'Français', lang: 'fr' },
     de: { label: 'Deutsch', lang: 'de' },
     es: { label: 'Español', lang: 'es' },
     it: { label: 'Italiano', lang: 'it' },
     pt: { label: 'Português', lang: 'pt' },
     nl: { label: 'Nederlands', lang: 'nl' },
     ru: { label: 'Русский', lang: 'ru' },
     'zh-cn': { label: '简体中文', lang: 'zh-CN' },
     'zh-tw': { label: '繁體中文', lang: 'zh-TW' },
     ja: { label: '日本語', lang: 'ja' },
     th: { label: 'ไทย', lang: 'th' },
     ko: { label: '한국어', lang: 'ko' },
   },
   ```

   As built, the locales live in `src/utils/i18n.mjs` (single source of truth, imported by `astro.config.mjs`), not in the config itself: add a language there. The key becomes the URL prefix; `lang` selects the built-in UI translation file. **For the POC (D1/D3), start with `root` + `fr` only** and add the other locales one by one later (each locale added = one entry here + its translated pages).
2. Per-language site title and default description: one entry per language in `src/utils/site_meta.mjs` (done since 2026-12-29). `src/starlightRouteData.ts` applies the description to pages that have none. **A language without an entry shows the English title and description.**
3. Sidebar: add `translations: { fr: '...', de: '...' }` to each of the ~40 unique labels (derive the list from the `label:` fields in `astro.config.mjs`). Links need no change — the locale prefix is injected automatically.
4. Nothing else needed for the selector, the sitemap or the 404 page (all automatic).

### Step 2 — Component adaptation

1. **`src/components/AutoSubpagesList.astro`** (used by ~30 pages): `getCollection('docs')` will return locale-prefixed ids (`fr/esp3d/...`). Fix: filter entries on the current locale (`Astro.currentLocale`), handle fallback pages (entries without a locale prefix), and prefix the computed `href`s with the locale.
2. **`src/components/Pagination.astro`**: the ESP-command fallback (`commands/espXXX` siblings) builds hrefs without a locale prefix — same fix.
3. Audit the rest: `Banner`, `Footer`, `Sidebar`, `PageTitle`, `PageSidebar`, `InfoPanel` are thin wrappers with no hard-coded text (no change); check `Mermaid.astro` (probably fine).
4. `patches/`: no change expected (the patched `navigation.ts` handles locales), but re-verify after a Starlight upgrade.

### Step 3 — Translated content

**Remaining (2027-01-01):** the same 14 pages in `fr`, `zh-cn` and `zh-tw`, added in English on 2026-12-27 (`06fa28db`) and unchecked in the tracking files: the 13 pages of `ESP3D-X/Version_2X/documentation/reference-docs/`, and `tools/discovery/netneighbor/user-guide/index.md`. They are served in English with the notice until then.

1. **Tracking file (D5):** one file per language listing the pages to translate, e.g. `docs/roadmap/i18n_translation_fr.md` (generated from the English tree, with a checkbox per page and a section per sidebar section/sub-section). It drives the translation runs and shows progress; the POC language gets the first one.
2. **Translation runs are per language, section by section (D5):** translate one section (or sub-section) at a time, never a whole language in one block — this keeps each translation context small and reviewable.
3. **Method (D2):** automatic translation first; community corrections afterwards.
4. Create `src/content/docs/fr/` (etc.) **only for translated pages**; everything else falls back automatically with the notice.
5. Translation rules: translate `title`, `description` and body text; keep code blocks, commands, paths, badges, GitHub links and **internal links** (`/esp3d/...`, no locale prefix: the build adds it) untouched; keep mermaid diagram sources unchanged when possible (cache reuse — a re-translated diagram means a headless-Chromium re-render).
6. Images: for pages with relative `./x.png` references, either copy the referenced images into the locale folder or convert the references to absolute `/img/...` paths.
7. Keep the frontmatter (`weight`, `sidebar.label` translated, ...).
8. A new page needs its sidebar entry (with `translations`) unless its folder is `autogenerate`d — same rule as today.

### Step 4 — Build, SEO, verification

1. Volume: ~919 × 13 ≈ 12 000 routes (fallbacks included). Build time grows well beyond the current 78 s; keep `.cache/mermaid/` warm.
2. `npm run build` must exit 0; the page count is the quick check (update the AGENTS.md baseline once the new count is stable).
3. Sitemap hreflang: automatic — verify in `dist/`.
4. Pagefind: one index per language (checked in `dist/`, decision D5); the search box itself is still to be tried in each language.
5. Check internal links in `dist/`; spot-check `/fr/`, `/de/`, `/zh-cn/` pages, the language selector and the "not translated" notice.
6. GA/AdSense: no change.

### Step 5 — Progressive rollout and maintenance

1. **Rollout order (D3): `fr` (POC) first, then Chinese (`zh-cn`/`zh-tw`), then batches** of the remaining locales; each batch = entry in `src/utils/i18n.mjs` + entry in `src/utils/site_meta.mjs` + sidebar `translations` + tracking file + translated pages. Done: `fr`, `zh-tw`, `zh-cn`, `es`, `it`. Left: `de`, `pt`, `nl`, `ru`, `ja`, `th`, `ko` (`de` is next, decided 2027-01-01; order of the others not decided).
2. A new English page is visible everywhere through the fallback; translate it when ready (add it to the language's tracking file).
3. The tracking file (Step 3.1) is the progress tracker; a small script can regenerate the "not yet translated" list when the English tree changes.
4. When a page text changes in English, the translations go stale — the fallback notice does not cover this; consider a periodic diff of `src/content/docs/` vs each locale folder.
5. Update this document's Progress log and the map row when the plan moves.

## Open items

- Translate the 14 remaining pages in `fr`, `zh-cn`, `zh-tw` (Step 3).
- Next language: `de` (decided by the maintainer, 2027-01-01). Choose the order of the 6 others (Step 5).

## Solved items

- **Content links are localized at build time** (found 2026-12-13, solved 2026-12-27 in `06fa28db`). The solution is a **remark** plugin, `integrations/remark-site-links.js`, registered in `astro.config.mjs` under `markdown.remarkPlugins`. There is no rehype plugin for this.
  - On a page under `src/content/docs/<locale>/`, it adds the locale prefix to links to existing English pages: Markdown links, raw-HTML `<a href>` and MDX `href` attributes. Images, files and redirects are kept.
  - It also turns GitHub links to ESP3D-X documents hosted on the site (`integrations/esp3dx-doc-pages.json`) into links to the site pages.
  - **The sources keep `/esp3d/...` links without a prefix, on purpose.** To check the result, look in `dist/`, not in `src/content/docs/`. Example: the `fr` commands index keeps its `href="/esp3d/..."` rows in the source and links to `/fr/esp3d/...` in `dist/`.
  - Known limit: an untranslated page is rendered from the English file, so its own content links stay in English. In the 2026-12-31 build: 30 links in each of `fr`, `zh-cn`, `zh-tw`, all on the 14 missing pages; 0 in `es` and `it`. Translating the pages removes them.

## Progress log

- [x] 2026-12-12: plan written (this document), map row added.
- [x] 2026-12-13: decisions D1–D5 taken (one-language POC, automatic translation + community corrections, `fr` → Chinese → batches, `zh-cn`/`zh-tw`, per-language tracking file translated section by section).
- [x] 2026-12-13: **Step 1 done** — `astro.config.mjs`: `defaultLocale: 'root'` + `locales` (`root` en, `fr` fr) + `translations: { fr: … }` on every translatable sidebar label (product/brand names and labels identical in French left untouched). Build verified: **1837 pages in 77 s** (889 → 1837 with `fr` fallbacks, time unchanged thanks to the warm mermaid cache), exit 0. Checks: `<html lang="fr">` on `/fr/` pages; French sidebar labels; language selector (native `<select>`, English + Français); "untranslated" notice on fallback pages ("Ce contenu n'est pas encore disponible dans votre langue."); sitemap hreflang en/fr (3672 entries); Pagefind indexes 1838 files (7.98 s). Known limitation until step 2: `AutoSubpagesList`/`Pagination` links on `/fr/` pages are not locale-prefixed yet.
- [x] 2026-12-13: **Step 2 done** — locale-aware components via a new shared `src/utils/i18n.mjs` (locales single source of truth, imported by `astro.config.mjs` and both components). `AutoSubpagesList`: list built from root entries (canonical set), a translated entry only overrides title/description, hrefs prefixed with the locale. `Pagination`: ESP-command fallback siblings localized, plus hardcoded frontmatter `prev`/`next` hrefs rewritten to the locale on locale pages. Build green: **1837 pages**, exit 0. Checks: `/fr/` AutoSubpagesList 90/90 links `/fr/`-prefixed (EN page unchanged, 0 `/fr/` links); Pagination correct on FR esp100/esp107 and TFT sunton-28 (frontmatter + fallback); **0 `/fr/` href leaks across 920 EN pages**. Component audit (step 2.3): Banner/Footer/Sidebar/PageTitle/PageSidebar/InfoPanel/Mermaid have no hardcoded absolute hrefs or visible text — no change. Found (solved 2026-12-27, see **Solved items**) that content links hardcoded in Markdown/raw-HTML bodies are not localized — pre-existing, needs a decision before step 4.
- [x] 2026-12-13: **Step 3 started** — `fr` tracking file + first translated sections (POC): first series of 8 pages committed (`8a24683c`, local-model translation, accepted by the maintainer, coord note `coord_note_esp3dio_fr_first_series_2026-12-13.md`); then aligned with the validated output (overview title "Qu'est-ce qu'ESP3D ?", showcase "Galerie"), four wording fixes, all sidebar `fr: 'Vitrine'` → `'Galerie'` (8 labels); tracking file `docs/roadmap/i18n_translation_fr.md` created (919 pages, 8 ticked). Build green: 1837 pages, exit 0.
- [x] 2026-12-18: `fr` complete, 919 pages (`5391ce4e`).
- [x] 2026-12-22: `zh-tw` added, 919 pages (`68c82ad1`).
- [x] 2026-12-25: `zh-cn` added, 919 pages (`ad0fa1ec`).
- [x] 2026-12-27: content links localized by `integrations/remark-site-links.js`; 14 English pages added (919 → 933), listed in the `fr`, `zh-tw`, `zh-cn` tracking files (`06fa28db`).
- [x] 2026-12-28: `AutoSubpagesList` and `Pagination` no longer mix languages (`01929d47`); `es` added, 933 pages (`fff7640b`).
- [x] 2026-12-29: site title and default description per language, `src/utils/site_meta.mjs` + `src/starlightRouteData.ts` (`3bbb4dc1`).
- [x] 2026-12-31: `it` added, 933 pages (`4debdc6b`). Its `site_meta.mjs` entry was written after that commit.
- [ ] Step 3: the 14 remaining pages in `fr`, `zh-cn`, `zh-tw`.
- [ ] Step 4: partly verified on 2027-01-01, by reading the `dist/` of 2026-12-31 (no new build). OK: page count; links in page content (no link to a missing page, anchors not checked); untranslated notice (one `fr` page checked); sitemap (5592 URLs, hreflang for the 6 languages); one Pagefind index per language. Still to do: try the search and the language selector in a browser for each language.
- [ ] Step 5: rollout, 5 of 12 languages done; left: `de`, `pt`, `nl`, `ru`, `ja`, `th`, `ko`.

## Session notes

Historical: each note describes the state on its date. For the current state, read the status line, Current site state and Solved items.

- 2026-12-12: plan drafted after a survey of the repo and of the installed Starlight 0.38.3 package (all "Verified facts" above were read in `node_modules`, not guessed). No code change yet; this document and the `docs/README.md` map row are the only changes in the working tree.
- 2026-12-13: D1–D5 decided by the maintainer: POC with one language first; automatic translation with community corrections; order `fr` → Chinese → batches; `zh-cn`/`zh-tw` keys; Pagefind verified-then-decided plus a per-language tracking file with section-by-section translation runs (small contexts). Steps 1/3/5 and the Progress log updated accordingly; still no code change.
- 2026-12-13: step 1 implemented (`astro.config.mjs` only: `defaultLocale`, `locales` root+fr, sidebar `translations: { fr: … }` on ~45 labels; verified against the installed schema — `translations` is valid on links, groups and autogenerate items). Build green: 1837 pages / 77 s; all POC checks pass (see Progress log). Note: the console on this machine misdisplays UTF-8 accents (shows "Francais"); the files and `dist/` output are correct UTF-8 (byte-checked). Next: step 2 (components), then the `fr` tracking file and the first translated sections.
- 2026-12-13: step 2 implemented — new `src/utils/i18n.mjs` (locales single source of truth + `isLocaleEntryId`/`stripLocaleFromId`), wired into `astro.config.mjs` (imports `locales`); `AutoSubpagesList.astro` and `Pagination.astro` made locale-aware (root entries canonical, translated entries override title/description, hrefs locale-prefixed; Pagination also rewrites hardcoded frontmatter `prev`/`next` on locale pages). Build green: 1837 pages; all step 2 checks pass (see Progress log). Audit confirms the other components need no change. Found and documented (now under **Solved items**) that content links hardcoded in Markdown/raw-HTML bodies are not localized (352 hrefs / 72 FR pages) — pre-existing, not a step 2 regression. Next: maintainer tests the fallback behaviour, then decide the content-link approach and start step 3 (`fr` tracking file).
- 2026-12-13: UI fix found while the maintainer tested the fallback — the header language selector truncated the language name (Starlight `LanguageSelect.astro` hardcodes `width="7em"` inline; with the translate-icon + caret padding only ~56px of text fit, so "Français" was ellipsised). Widened to `9em` via a `src/styles/custom.css` override (`starlight-lang-select label { --sl-select-width: 9em !important }` — `!important` needed to beat the inline style); 9em also fits later long labels ("Português", "Nederlands"). Build green (1837 pages), rule confirmed in the delivered CSS.
- 2026-12-13: **session handover (context limit reached).** Maintainer tested the fallback himself and **validated step 2** ("c'est pas mal", untranslated notice OK, selector text now fully displayed). State of the working tree (branch `starlight-astro-porting`, **nothing committed yet**):
  - Modified: `astro.config.mjs`, `src/components/AutoSubpagesList.astro`, `src/components/Pagination.astro`, `src/styles/custom.css`, `docs/README.md`.
  - New (untracked): `src/utils/i18n.mjs`, `docs/roadmap/multilingual_i18n_plan.md` (this file).
  - **Do not stage/commit:** `docs/inter_project_rules.md` (maintainer's own pre-existing change) and `../multilangue.txt`.
  - Proposed commit message (updated to include the selector fix): `feat(i18n): multilingual POC — locales config, locale-aware components, wider language selector` — full text was given to the maintainer in the 2026-12-13 session; regenerate from the diff if needed.
  - Line endings: docs LF (`.gitattributes`), `.astro` files CRLF in the working tree but LF in the index (pre-existing, `core.autocrlf`) — commits are clean.
  - Next session: (1) commit steps 1–2 if the maintainer confirms; (2) [done 2026-12-27, see Solved items] decide the **content-link approach** (Open items — rehype build-time rewrite recommended vs fix during translation) **before** starting step 3, since it shapes how translators work; (3) step 3: create `docs/roadmap/i18n_translation_fr.md` (checkbox per page, one section per sidebar section/sub-section) and translate section by section into `src/content/docs/fr/`.
  - Reminders: never delete `.cache/mermaid/`; console misdisplays UTF-8 accents (files/`dist` are correct); `patches/` holds a patch-package patch of Starlight `utils/navigation.ts` (locale-aware) — re-check on Starlight upgrades; build baseline 1837 pages / ~52–120 s.
- 2027-01-01: document brought in line with the repository (it had stopped at 2026-12-13). Facts read in git, in the sources and in the `dist/` of 2026-12-31; no code change.