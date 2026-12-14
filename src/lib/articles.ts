import type { CollectionEntry } from 'astro:content';

export type ArticleEntry = CollectionEntry<'articles'>;

export interface ArticleGroup {
  name: string;
  isSeries: boolean;
  posts: ArticleEntry[];
}

// Single source of truth for article ordering across the articles index,
// the article sidebar, and the text-only index. Essays lead, followed by
// any numbered series (starting with the core model-checking sequence),
// then standalone technical sections in reading order.
const SERIES_ORDER = ['Hale as a general model checker'];
const SECTION_ORDER = ['Language', 'Systems', 'Internals'] as const;

function sortSection(posts: ArticleEntry[]): ArticleEntry[] {
  return [...posts].sort(
    (a, b) =>
      (a.data.order ?? Number.MAX_SAFE_INTEGER) - (b.data.order ?? Number.MAX_SAFE_INTEGER) ||
      a.data.title.localeCompare(b.data.title),
  );
}

export function groupArticles(all: ArticleEntry[]): ArticleGroup[] {
  const groups: ArticleGroup[] = [];

  const essays = sortSection(all.filter((p) => p.data.section === 'Essays'));
  if (essays.length > 0) {
    groups.push({ name: 'Essays', isSeries: false, posts: essays });
  }

  const seriesNames = [
    ...new Set(
      all
        .filter((p) => p.data.series)
        .map((p) => p.data.series as string),
    ),
  ].sort((a, b) => {
    const ia = SERIES_ORDER.indexOf(a);
    const ib = SERIES_ORDER.indexOf(b);
    if (ia !== -1 || ib !== -1) {
      return (ia === -1 ? Number.MAX_SAFE_INTEGER : ia) - (ib === -1 ? Number.MAX_SAFE_INTEGER : ib);
    }
    return a.localeCompare(b);
  });

  for (const name of seriesNames) {
    const posts = all
      .filter((p) => p.data.series === name)
      .sort((a, b) => (a.data.part ?? 0) - (b.data.part ?? 0));
    if (posts.length > 0) {
      groups.push({ name, isSeries: true, posts });
    }
  }

  for (const section of SECTION_ORDER) {
    const posts = sortSection(all.filter((p) => p.data.section === section));
    if (posts.length > 0) {
      groups.push({ name: section, isSeries: false, posts });
    }
  }

  return groups;
}
