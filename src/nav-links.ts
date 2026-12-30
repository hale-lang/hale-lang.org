export interface NavLink {
  href: string;
  label: string;
  matchPrefix?: string;
}

export const navLinks: NavLink[] = [
  { href: '/docs', label: 'Docs', matchPrefix: '/docs' },
  { href: '/examples', label: 'Examples', matchPrefix: '/examples' },
  { href: '/packages', label: 'Packages', matchPrefix: '/packages' },
  { href: '/install', label: 'Install', matchPrefix: '/install' },
];
