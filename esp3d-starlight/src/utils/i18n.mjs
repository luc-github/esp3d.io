/**
 * Single source of truth for the site's locales.
 *
 * Imported by `astro.config.mjs` (Starlight `locales` option) and by the
 * i18n-aware components (`AutoSubpagesList`, `Pagination`), which need the
 * locale keys to tell locale entries (`fr/…`) from root entries (`…`) in the
 * `docs` content collection. Starlight exposes no public API for the locale
 * keys, hence this module.
 *
 * Adding a locale = one entry here (the config picks it up) + translated pages
 * under `src/content/docs/<key>/` + sidebar `translations` in astro.config.mjs.
 * See docs/roadmap/multilingual_i18n_plan.md.
 */

export const locales = {
	root: { label: 'English', lang: 'en' },
	fr: { label: 'Français', lang: 'fr' },
	'zh-tw': { label: '繁體中文', lang: 'zh-TW' },
	'zh-cn': { label: '简体中文', lang: 'zh-CN' },
	es: { label: 'Español', lang: 'es' },
	it: { label: 'Italiano', lang: 'it' },
	de: { label: 'Deutsch', lang: 'de' }
};

/** Locale keys other than `root` — the URL prefixes of the non-default languages. */
export const localeKeys = Object.keys(locales).filter((key) => key !== 'root');

/** True when a docs collection entry id belongs to a non-root locale (e.g. `fr/esp3d/…`). */
export function isLocaleEntryId(id) {
	return localeKeys.some((key) => id === key || id.startsWith(`${key}/`));
}

/** Strip the leading locale key from an entry id; root entries are returned unchanged. */
export function stripLocaleFromId(id) {
	for (const key of localeKeys) {
		if (id.startsWith(`${key}/`)) return id.slice(key.length + 1);
	}
	return id;
}
