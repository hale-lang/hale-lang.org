import { defineCollection, z } from 'astro:content';
import { glob } from 'astro/loaders';

const docs = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/docs' }),
  schema: z.object({
    title: z.string(),
    description: z.string().optional(),
    sourcePath: z.string().optional(),
    section: z.string().optional(),
    tier: z.enum(['stable', 'experimental']).optional(),
  }),
});

export const collections = { docs };
