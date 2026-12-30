#!/usr/bin/env node
/*
  Sync compiler release metadata from a hale-lang/hale checkout:
    - hale/Cargo.toml    → src/generated/release.json
    - hale/CHANGELOG.md  → src/generated/releases.json

  Documentation pages in src/content/docs/ are authored directly in this
  repository and are never overwritten by this script.

  Usage: node scripts/sync-docs.mjs [path/to/hale]
*/
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const HALE = process.argv[2] || join(process.env.HOME || '', 'code/hale-lang/hale');

if (!existsSync(join(HALE, 'Cargo.toml'))) {
  console.error(`hale checkout not found at ${HALE}`);
  process.exit(1);
}

async function main() {
  await mkdir('src/generated', { recursive: true });

  const cargo = await readFile(join(HALE, 'Cargo.toml'), 'utf8');
  const version = cargo.match(/^\s*version\s*=\s*"([^"]+)"/m)?.[1];
  if (!version) {
    console.error('could not read workspace version from hale/Cargo.toml');
    process.exit(1);
  }
  const release = {
    version,
    minor: version.split('.').slice(0, 2).join('.'),
    prerelease: version.startsWith('0.') || version.includes('-'),
  };
  await writeFile('src/generated/release.json', JSON.stringify(release, null, 2) + '\n');

  const changelogPath = join(HALE, 'CHANGELOG.md');
  const freshReleases = existsSync(changelogPath)
    ? [
        ...(await readFile(changelogPath, 'utf8')).matchAll(
          /^## v(\d+\.\d+\.\d+)\s+—\s+(.+?)\s+\((\d{4}-\d{2}-\d{2})\)\s*$/gm
        ),
      ].map((m) => ({ version: m[1], title: m[2], date: m[3] }))
    : [];

  let priorReleases = [];
  if (existsSync('src/generated/releases.json')) {
    try {
      priorReleases = JSON.parse(await readFile('src/generated/releases.json', 'utf8'));
    } catch {}
  }
  const seen = new Set(freshReleases.map((r) => r.version));
  const merged = [...freshReleases, ...priorReleases.filter((r) => !seen.has(r.version))];
  await writeFile('src/generated/releases.json', JSON.stringify(merged, null, 2) + '\n');

  console.log(`release metadata synced: v${version} (${merged.length} changelog entries)`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
