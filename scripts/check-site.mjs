#!/usr/bin/env node
/*
  Storefront verification gate:
    1. Every Hale (.hl) snippet compiles via `hale check`
    2. Every internal link and #anchor in dist/ resolves
    3. Inline HTML spacing has no missing whitespace before tags
    4. The pond package table covers all directories in pond (when present)
    5. Prose discipline: "lotus" only for the C runtime substrate, scoped "model-checked"

  Usage: node scripts/check-site.mjs [--hale <bin>] [--pond <dir>] [--skip-hale]
*/
import { readFile, readdir, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join, extname } from 'node:path';
import { tmpdir } from 'node:os';

const run = promisify(execFile);

const argv = process.argv.slice(2);
const flag = (name, fallback = null) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};
const HALE = flag('--hale', process.env.HALE_BIN || 'hale');
const POND = flag('--pond', join(process.env.HOME || '', 'code/hale-lang/pond'));
const SKIP_HALE = argv.includes('--skip-hale');
const DIST = 'dist';

const findings = [];
const fail = (where, msg) => findings.push(`${where}: ${msg}`);
const notes = [];
const note = (msg) => notes.push(msg);

async function walk(dir, pred = () => true) {
  const out = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...(await walk(p, pred)));
    else if (pred(p)) out.push(p);
  }
  return out;
}

function readTemplate(src, openIdx) {
  let i = openIdx + 1, out = '';
  while (i < src.length) {
    const c = src[i];
    if (c === '\\') {
      const n = src[i + 1];
      out += n === '`' ? '`' : n === '$' ? '$' : n === '\\' ? '\\' : '\\' + n;
      i += 2;
      continue;
    }
    if (c === '`') return { text: out, end: i };
    out += c;
    i++;
  }
  return null;
}

function extractSnippets(src, file) {
  const found = [];

  let filePrelude = '';
  const fp = /\bconst\s+_prelude\s*=\s*`/.exec(src);
  if (fp) {
    const t = readTemplate(src, fp.index + fp[0].length - 1);
    if (t) filePrelude = t.text;
  }

  const decl = /\bconst\s+(\w+)\s*=\s*`/g;
  for (let m; (m = decl.exec(src)); ) {
    const t = readTemplate(src, decl.lastIndex - 1);
    if (!t) continue;
    const name = m[1];
    const tag = new RegExp(`<Hale\\b[^>]*\\bcode=\\{${name}\\}[^>]*>`).exec(src);
    if (!tag) continue;
    const title = /\btitle=["']([^"']+)["']/.exec(tag[0]);
    if (!title) {
      fail(`${file} (${name})`, 'rendered by <Hale> with no title');
      continue;
    }
    const langMatch = /\blang=["']([^"']+)["']/.exec(tag[0]);
    const lang = langMatch ? langMatch[1] : 'hale';
    let prelude = '';
    const pre = new RegExp(`\\bconst\\s+${name}_prelude\\s*=\\s*\``).exec(src);
    if (pre) {
      const pt = readTemplate(src, pre.index + pre[0].length - 1);
      if (pt) prelude = pt.text;
    }
    found.push({ file, title: title[1], lang, code: t.text, prelude: filePrelude + prelude });
  }
  return found;
}

const isNonHalePanel = (s) =>
  s.lang !== 'hale' ||
  /^hale\b/.test(s.title) ||
  s.title === 'toolchain' ||
  (extname(s.title) !== '' && extname(s.title) !== '.hl');

async function checkSnippets() {
  const files = await walk('src', (p) => p.endsWith('.astro'));
  const snippets = [];
  for (const f of files) snippets.push(...extractSnippets(await readFile(f, 'utf8'), f));

  // Also check every program in src/examples/manifest.mjs
  const { examples } = await import('../src/examples/manifest.mjs');
  for (const ex of examples) {
    snippets.push({
      file: 'src/examples/manifest.mjs',
      title: ex.file,
      lang: 'hale',
      code: ex.program,
      prelude: '',
    });
  }

  // Also check every standalone runnable ```hale block in src/content/docs/*.md
  const docFiles = await walk('src/content/docs', (p) => p.endsWith('.md'));
  for (const df of docFiles) {
    const md = await readFile(df, 'utf8');
    for (const [idx, m] of [...md.matchAll(/```hale\n([\s\S]*?)```/g)].entries()) {
      const code = m[1];
      if (
        (!/\bfn\s+main\s*\(/.test(code) && !/\btarget\s+wasm\b/.test(code)) ||
        /^\s*import\s+"/m.test(code)
      ) {
        continue;
      }
      snippets.push({
        file: df,
        title: `doc_block_${idx}.hl`,
        lang: 'hale',
        code,
        prelude: '',
      });
    }
  }

  const source = snippets.filter((s) => !isNonHalePanel(s));
  const skipped = snippets.filter((s) => isNonHalePanel(s));

  note(
    `snippets: ${source.length} Hale program(s), ${skipped.length} non-Hale panel(s) skipped (${
      [...new Set(skipped.map((s) => s.title))].join(', ') || 'none'
    })`
  );

  if (SKIP_HALE) {
    note('hale check: SKIPPED (--skip-hale)');
  } else {
    const dir = await mkdtemp(join(tmpdir(), 'hale-site-'));
    try {
      for (const [n, s] of source.entries()) {
        const base = `${n}-${s.title.replace(/[^\w.-]/g, '_')}`;
        const target = join(dir, base.endsWith('.hl') ? base : base + '.hl');
        await writeFile(target, (s.prelude || '') + s.code.trim() + '\n');
        try {
          await run(HALE, ['check', target]);
        } catch (e) {
          const out = `${e.stdout || ''}${e.stderr || ''}`.trim();
          fail(`${s.file} (${s.title})`, `hale check rejected this snippet:\n${out}`);
        }
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
}

async function checkLinks() {
  if (!existsSync(DIST)) {
    note('links: SKIPPED — no dist/, run `npm run build` first');
    return;
  }
  const pages = await walk(DIST, (p) => p.endsWith('.html'));
  const ids = new Map();
  const routes = new Set();

  const routeOf = (p) => {
    const r = '/' + p.slice(DIST.length + 1).replace(/index\.html$/, '').replace(/\.html$/, '');
    return r.replace(/\/+$/, '') || '/';
  };

  for (const p of pages) {
    const html = await readFile(p, 'utf8');
    const route = routeOf(p);
    routes.add(route);
    // Astro redirect stub pages contain <meta http-equiv="refresh">; skip anchor checks on stubs
    if (/http-equiv=["']refresh["']/i.test(html)) continue;
    const set = new Set();
    for (const m of html.matchAll(/\sid=["']([^"']+)["']/g)) set.add(m[1]);
    ids.set(route, set);
  }
  for (const p of await walk(DIST, (p) => !p.endsWith('.html'))) routes.add(routeOf(p));

  for (const p of pages) {
    const html = await readFile(p, 'utf8');
    if (/http-equiv=["']refresh["']/i.test(html)) continue;
    const from = routeOf(p);
    for (const m of html.matchAll(/\shref=["']([^"']+)["']/g)) {
      const href = m[1];
      if (/^(https?:|mailto:|#|data:|\/\/)/.test(href) || !href.startsWith('/')) continue;
      const [pathPart, anchor] = href.split('#');
      const target = pathPart.split('?')[0].replace(/\/+$/, '') || '/';
      if (!routes.has(target)) {
        fail(from, `broken internal link → ${href}`);
        continue;
      }
      if (anchor && ids.has(target) && !ids.get(target).has(anchor)) {
        fail(from, `link → ${href} but #${anchor} exists on no element there`);
      }
    }
  }
  note(`links: crawled ${pages.length} page(s)`);
}

async function checkTypography() {
  if (!existsSync(DIST)) return;
  const pages = (await walk(DIST, (p) => p.endsWith('.html'))).filter(
    (p) =>
      !p.includes(`${DIST}/docs/`) &&
      !p.includes(`${DIST}/articles/`) &&
      !p.includes(`${DIST}/play/`)
  );

  for (const p of pages) {
    const html = await readFile(p, 'utf8');
    if (/http-equiv=["']refresh["']/i.test(html)) continue;
    for (const m of html.matchAll(/([a-z,;:])<(a\s|code[\s>]|strong[\s>]|em[\s>])/g)) {
      const at = Math.max(0, m.index - 55);
      const context = html.slice(at, m.index + 40).replace(/<[^>]*>/g, '');
      fail(p, `no space before inline element: "…${context.trim()}…"`);
    }
  }
}

async function checkPackages() {
  if (!existsSync(POND)) {
    note(`packages: SKIPPED — no pond checkout at ${POND}`);
    return;
  }
  const src = await readFile('src/pages/packages.astro', 'utf8');
  const listed = new Set();
  for (const m of src.matchAll(/\['([^']+)',\s*'/g)) {
    for (const n of m[1].split(' · ')) listed.add(n.split('/')[0].replace(/\*$/, ''));
  }
  let entries;
  try {
    entries = await readdir(POND, { withFileTypes: true });
  } catch (e) {
    note(`packages: SKIPPED — cannot read ${POND} (${e.code || e.message})`);
    return;
  }
  const onDisk = entries
    .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
    .map((e) => e.name);

  for (const pkg of onDisk) {
    if (pkg === 'heron') continue;
    if (!listed.has(pkg)) {
      fail('src/pages/packages.astro', `pond ships \`${pkg}\` but the catalogue omits it`);
    }
  }
  note(`packages: ${onDisk.length - 1} pond package(s) checked against the catalogue`);
}

const SCOPE_NEAR =
  /model|transcri|audit|proof|substrate|claim|artifact|boundary|specif|advisor|verify|witness|correspond|genmc/i;

async function checkProse() {
  const files = await walk(
    'src',
    (p) => (p.endsWith('.astro') || p.endsWith('.md')) && !p.includes('src/content/docs')
  );

  for (const f of files) {
    const text = await readFile(f, 'utf8');
    const lines = text.split('\n');
    lines.forEach((line, i) => {
      const at = `${f}:${i + 1}`;
      if (
        /\blotus\b/i.test(line) &&
        !/runtime|substrate|lotus_|C-runtime|C runtime/i.test(line)
      ) {
        fail(at, `"lotus" names the C runtime substrate; the language construct is "locus"`);
      }
      for (const word of ['model-checked', 'model checked']) {
        if (!line.toLowerCase().includes(word)) continue;
        const context = lines
          .slice(Math.max(0, i - 2), i + 3)
          .join(' ')
          .replace(/model[- ]check(ed|s|ing)?/gi, '');
        if (!SCOPE_NEAR.test(context)) {
          fail(at, `"${word}" with no scope nearby — specify what was modeled`);
        }
      }
    });
  }
  note(`prose: ${files.length} authored file(s) scanned`);
}

async function main() {
  await checkSnippets();
  await checkLinks();
  await checkTypography();
  await checkPackages();
  await checkProse();

  for (const n of notes) console.log(`  · ${n}`);
  if (findings.length) {
    console.error(`\ncheck-site: ${findings.length} finding(s)\n`);
    for (const f of findings) console.error(`  ${f}\n`);
    process.exit(1);
  }
  console.log('\ncheck-site: clean');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
