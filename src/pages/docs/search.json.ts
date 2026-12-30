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
  const entries = await getCollection('docs');
  const index = entries
    .map((e) => ({
      title: e.data.title,
      href: entryIdToHref(e.id),
      section: e.data.section ?? 'Documentation',
      description: e.data.description ?? '',
      headings: extractHeadings(e.body),
      isDna: (e.data.section ?? '').includes('DNA') || e.id.startsWith('dna/'),
    }))
    // Prioritize core language & spec ahead of optional DNA/Habitat in default results
    .sort((a, b) => Number(a.isDna) - Number(b.isDna) || a.href.localeCompare(b.href))
    .map(({ isDna, ...rest }) => rest);

  return new Response(JSON.stringify(index), {
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
};
