import { defineCollection } from 'astro:content';
import { z } from 'astro/zod';
import { glob } from 'astro/loaders';
import { docsSchema } from '@astrojs/starlight/schema';

export const collections = {
	docs: defineCollection({
		/**
		 * Same base and pattern as Starlight's `docsLoader()` (so page ids do not change), plus
		 * `retainBody: false`: the raw source of each page is not kept in the content data store.
		 * With many locales the store, serialised as one string, went over V8's max string length.
		 * Nothing reads `entry.body` (checked in `src/`, `integrations/` and Starlight).
		 */
		loader: glob({
			base: './src/content/docs',
			pattern: '**/[^_]*.{markdown,mdown,mkdn,mkd,mdwn,md,mdx}',
			retainBody: false,
		}),
		/** `weight` orders pages in AutoSubpagesList (parsed there, so any value is kept). */
		schema: docsSchema({ extend: z.object({ weight: z.unknown().optional() }) }),
	}),
};
