export interface NavLink {
  href: string;
  label: string;
  matchPrefix?: string;
}

export const navLinks: NavLink[] = [
  { href: '/why', label: 'Why Hale', matchPrefix: '/why' },
  { href: '/docs', label: 'Docs', matchPrefix: '/docs' },
  { href: '/examples', label: 'Examples', matchPrefix: '/examples' },
  { href: '/articles', label: 'Articles', matchPrefix: '/articles' },
  { href: '/packages', label: 'Packages', matchPrefix: '/packages' },
  { href: '/install', label: 'Install', matchPrefix: '/install' },
];
