/**
 * Site title and default description, per language (BCP-47 tag, as in `lang`
 * of `i18n.mjs`).
 *
 * - `title`: Starlight `title` option (browser tab, `og:site_name`).
 * - `description`: used for the pages that have no `description` of their own.
 *   Starlight accepts a single description, so `src/starlightRouteData.ts`
 *   puts the translated one on the pages of the other languages.
 *
 * Adding a language = one entry here. A language without an entry shows English.
 */
export const siteMeta = {
	en: {
		title: 'ESP3D Ecosystem',
		description: 'Official documentation of the ESP3D Ecosystem',
	},
	fr: {
		title: 'Écosystème ESP3D',
		description: "Documentation officielle de l'écosystème ESP3D",
	},
	'zh-TW': {
		title: 'ESP3D 生態系統',
		description: 'ESP3D 生態系統的官方文件',
	},
	'zh-CN': {
		title: 'ESP3D 生态系统',
		description: 'ESP3D 生态系统的官方文档',
	},
	es: {
		title: 'Ecosistema ESP3D',
		description: 'Documentación oficial del ecosistema ESP3D',
	},
	it: {
		title: 'Ecosistema ESP3D',
		description: "Documentazione ufficiale dell'ecosistema ESP3D",
	},
	de: {
		title: 'ESP3D-Ökosystem',
		description: 'Offizielle Dokumentation des ESP3D-Ökosystems',
	},
};

/** `{ en: 'ESP3D Ecosystem', fr: … }`, the shape of Starlight's `title` option. */
export const siteTitles = Object.fromEntries(
	Object.entries(siteMeta).map(([lang, { title }]) => [lang, title])
);
