import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';
import tailwindcss from '@tailwindcss/vite';
import { haleLight, haleDark, haleGrammar } from './src/code/themes.mjs';

if (process.env.BASE_URL && /^[a-z][a-z0-9+.-]*:\/\//i.test(process.env.BASE_URL)) {
  delete process.env.BASE_URL;
}

export default defineConfig({
  site: 'https://hale-lang.org',
  redirects: {
    '/features': '/docs',
    '/roadmap': '/docs',
    '/model': '/docs',
    '/why': '/docs',
    '/proof': '/docs/lean-proofs',
    '/tooling': '/docs/cli',
    '/agents': '/docs/cli',
    '/glossary': '/docs/reference',
    '/dna': '/docs/dna',
    '/community': '/docs',
    '/playground': '/examples',
    '/articles': '/docs',
    '/text': '/docs',
    '/docs/the-model': '/docs',
    '/docs/the-design': '/docs',
    '/docs/verification': '/docs/lean-proofs',
    '/docs/claims-as-theorems': '/docs/lean-proofs',
    '/docs/constitutions': '/docs/claims',
    '/docs/stability': '/docs/cli',
    '/docs/libraries': '/docs/modules',
    '/docs/habitat': '/docs/dna',
    '/docs/getting-started/install': '/docs/quickstart',
    '/docs/getting-started/first-run': '/docs/quickstart',
    '/docs/tutorial/job-queue': '/docs/quickstart',
    '/docs/basics/fallible': '/docs/control-and-errors',
    '/docs/systems/memory': '/docs/memory',
    '/docs/systems/replay': '/docs/replay',
    '/docs/systems/webassembly': '/docs/ffi-and-wasm',
    '/docs/services/bus': '/docs/bus',
    '/docs/services/concurrency': '/docs/concurrency',
    '/docs/services/api': '/docs/api',
    '/docs/services/build-an-api': '/docs/api',
    '/docs/spec': '/docs/reference',
    '/docs/spec/packages': '/docs/modules',
  },
  integrations: [sitemap()],
  vite: {
    plugins: [tailwindcss()],
  },
  markdown: {
    shikiConfig: {
      themes: { light: haleLight, dark: haleDark },
      langs: [haleGrammar],
    },
  },
});
