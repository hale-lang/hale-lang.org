# hale-lang.org

Website and documentation reader for the [Hale programming language](https://github.com/hale-lang/hale), built with [Astro](https://astro.build).

## Development

```sh
npm install
npm run dev          # http://localhost:4321
npm run build        # static build -> dist/
npm run check:site   # compile Hale snippets, crawl internal links & anchors, lint prose
```

## Syncing Documentation

The `/docs/*` guide and `/docs/spec/*` specification chapters are synced from the canonical `hale` compiler repository (`docs/src/` and `spec/`, excluding `decisions.md` and `design-rationale.md`):

```sh
node scripts/sync-docs.mjs ../hale
```

`sync-docs.mjs` generates:
- `src/content/docs/**` — guide chapters and normative spec pages (with stability tiers from `spec/stability.toml`)
- `src/generated/book-sidebar.json` — sidebar structure (with optional DNA & Habitat chapters collapsed at the bottom)
- `src/generated/release.json` & `src/generated/releases.json` — current workspace version and release changelog

## Layout

```text
src/
  code/                  Shiki light/dark themes and loader
  grammars/              Hale TextMate grammar (hale.tmLanguage.json)
  components/            SiteHeader, Footer, Hale (code listing), SearchDialog, ExampleRow
  layouts/               Base.astro, Docs.astro (3-column reader + TOC)
  pages/
    index.astro          Homepage
    install.astro        Toolchain installation & target matrix
    keys.astro           ML-DSA-65 release key verification
    examples.astro       Compiler-checked examples
    examples/[slug].*    Multi-locus walkthroughs & downloadable .hl sources
    packages.astro       hale fetch + pond library directory
    docs/[...slug].astro Documentation & specification routes
    docs/search.json.ts  Static client-side search index
    release/[file].ts    /release/pubkey endpoint
  styles/                tokens.css, global.css
scripts/
  sync-docs.mjs          Syncs docs/src + spec from hale checkout
  capture-examples.mjs   Captures compiler stdout & refusal diagnostics for examples
  check-site.mjs         Verifies snippets with `hale check`, links/anchors, and prose rules
  test-install.sh        Tests public/install.sh and ML-DSA-65 verification
```
