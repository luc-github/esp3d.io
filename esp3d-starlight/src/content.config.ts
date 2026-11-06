import { defineCollection } from 'astro:content';
import { z } from 'astro/zod';
import { docsLoader } from '@astrojs/starlight/loaders';
import { docsSchema } from '@astrojs/starlight/schema';

export const collections = {
	docs: defineCollection({
		loader: docsLoader(),
		/** `weight` orders pages in AutoSubpagesList (parsed there, so any value is kept). */
		schema: docsSchema({ extend: z.object({ weight: z.unknown().optional() }) }),
	}),
};
