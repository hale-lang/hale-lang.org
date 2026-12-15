import { defineCollection, z } from 'astro:content';
import { glob } from 'astro/loaders';
import { docsLoader } from '@astrojs/starlight/loaders';
import { docsSchema } from '@astrojs/starlight/schema';

export const ARTICLE_SECTIONS = ['Essays', 'Language', 'Systems', 'Internals'] as const;

// Articles & announcements — essays and technical write-ups of a single
// feature. Deliberately NOT a dated blog: no publish dates, no tags, no
// authors page, no archive by month. Organized by explicit series and
// sections so navigation follows reading order rather than chronology.
const articles = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/articles' }),
  schema: z.object({
    title: z.string(),
    // `announcement` — a release, in prose.
    // `article` — a technical piece about one thing.
    // `post` — an essay. Neither shipping news nor a single
    //   technical subject; the label matters because a reader
    //   opening a blog post expects an argument, and one opening a
    //   technical article expects a reference they can act on.
    kind: z.enum(['announcement', 'article', 'post']),
    // Who actually wrote the prose. REQUIRED, and deliberately so:
    // a default would silently attribute, and the whole point of the
    // field is that a reader should never have to guess. `ai` means
    // heavily machine-written, whatever the review process after.
    authorship: z.enum(['ai', 'human']),
    summary: z.string(),
    // Optional: the release this piece accompanies.
    version: z.string().optional(),
    // Optional: pieces that are chapters of one argument rather than
    // standalone. `series` is the shared title; `part` is reading order.
    series: z.string().optional(),
    part: z.number().int().positive().optional(),
    // Optional: grouping for standalone pieces that are not part of a
    // numbered series. `order` fixes reading order within the section.
    section: z.enum(ARTICLE_SECTIONS).optional(),
    order: z.number().int().positive().optional(),
  })
    // Half a series is a navigation bug: the sidebar would show a
    // heading with an unordered member, or an ordered member under no
    // heading. Catch it at build rather than in the rendered page.
    .refine(
      (d) => (d.series === undefined) === (d.part === undefined),
      { message: '`series` and `part` must be set together' },
    )
    // Every piece belongs to either a numbered series or a section,
    // never both and never neither, so nothing falls out of navigation.
    .refine(
      (d) => (d.series !== undefined) !== (d.section !== undefined),
      { message: 'set either `series` (+ `part`) or `section`, not both or neither' },
    )
    .refine(
      (d) => d.order === undefined || d.section !== undefined,
      { message: '`order` applies only to articles with a `section`' },
    ),
});

export const collections = {
  docs: defineCollection({ loader: docsLoader(), schema: docsSchema() }),
  articles,
};
