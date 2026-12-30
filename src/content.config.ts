import { defineCollection, z } from 'astro:content';
import { glob } from 'astro/loaders';

export const ARTICLE_SECTIONS = ['Essays', 'Language', 'Systems', 'Internals'] as const;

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

const articles = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/articles' }),
  schema: z
    .object({
      title: z.string(),
      kind: z.enum(['announcement', 'article', 'post']),
      authorship: z.enum(['ai', 'human']),
      summary: z.string(),
      version: z.string().optional(),
      series: z.string().optional(),
      part: z.number().int().positive().optional(),
      section: z.enum(ARTICLE_SECTIONS).optional(),
      order: z.number().int().positive().optional(),
    })
    .refine((d) => (d.series === undefined) === (d.part === undefined), {
      message: '`series` and `part` must be set together',
    })
    .refine((d) => (d.series !== undefined) !== (d.section !== undefined), {
      message: 'set either `series` (+ `part`) or `section`, not both or neither',
    })
    .refine((d) => d.order === undefined || d.section !== undefined, {
      message: '`order` applies only to articles with a `section`',
    }),
});

export const collections = { docs, articles };
