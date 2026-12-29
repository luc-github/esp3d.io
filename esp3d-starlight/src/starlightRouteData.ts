import { defineRouteMiddleware } from '@astrojs/starlight/route-data';
import { siteMeta } from './utils/site_meta.mjs';

/**
 * Pages without a `description` get the site description from Starlight, which
 * only knows the English one: use the text of the page's language instead.
 */
export const onRequest = defineRouteMiddleware((context) => {
	const { entry, head, lang } = context.locals.starlightRoute;
	if (entry.data.description) return;
	const description = (siteMeta as Record<string, { description: string }>)[lang]?.description;
	if (!description) return;
	for (const { tag, attrs } of head) {
		if (tag !== 'meta' || !attrs) continue;
		if (attrs.name === 'description' || attrs.property === 'og:description') {
			attrs.content = description;
		}
	}
});
