import type { APIRoute } from 'astro';
import { getCollection } from 'astro:content';

function entryIdToHref(id: string): string {
  const clean = id.replace(/\.md$/, '').replace(/(^|\/)index$/, '');
  return clean ? `/docs/${clean}` : '/docs';
}

function extractHeadings(body: string | undefined): string[] {
  if (!body) return [];
  const out: string[] = [];
  for (const m of body.matchAll(/^#{2,3}\s+(.+)$/gm)) {
    out.push(m[1].replace(/[`*_]/g, '').trim());
    if (out.length >= 24) break;
  }
  return out;
}

export const GET: APIRoute = async () => {
  const [docs, articles] = await Promise.all([
    getCollection('docs'),
    getCollection('articles'),
  ]);

  const docItems = docs.map((e) => ({
    title: e.data.title,
    href: entryIdToHref(e.id),
    section: e.data.section ?? 'Documentation',
    description: e.data.description ?? '',
    headings: extractHeadings(e.body),
    rank: (e.data.section ?? '').includes('DNA') || e.id.startsWith('dna/') ? 2 : 0,
  }));

  const articleItems = articles.map((a) => ({
    title: a.data.title,
    href: `/articles/${a.id}`,
    section: a.data.series ? `Articles · ${a.data.series}` : `Articles · ${a.data.section ?? 'Essays'}`,
    description: a.data.summary,
    headings: extractHeadings(a.body),
    rank: 1,
  }));

  const whyItem = {
    title: 'Why Hale',
    href: '/why',
    section: 'Overview',
    description:
      'How Hale compares to Go and Rust across region memory, share-nothing concurrency, placement lowering, and compiler-enforced architectural laws.',
    headings: [
      'Where Hale sits relative to Go and Rust',
      'No lifetimes, no locks, no async coloring',
      'Architectural laws that fail the build',
      'When Hale is not the right tool today',
    ],
    rank: 0,
  };

  const index = [whyItem, ...docItems, ...articleItems]
    .sort((a, b) => a.rank - b.rank || a.href.localeCompare(b.href))
    .map(({ rank, ...rest }) => rest);

  return new Response(JSON.stringify(index), {
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
};
