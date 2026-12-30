#!/usr/bin/env node
/*
  Download the latest published Hale compiler binary for CI verification.

  Reads the workspace version from src/generated/release.json. If `hale/Cargo.toml`
  on `main` has been bumped ahead of cutting a GitHub Release (`vX.Y.Z` returns 404),
  falls back to the newest published `v*` release on GitHub Releases and updates
  `src/generated/release.json` + `src/generated/releases.json` so the site's badge,
  changelog table, `install.sh`, and verified examples all match the released compiler.

  Usage: node scripts/fetch-hale.mjs [--target <triple>] [--out <dir>]
*/
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';

const run = promisify(execFile);
const REPO = 'hale-lang/hale';

const argv = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};

const TARGET = flag('--target', 'x86_64-unknown-linux-gnu');
const OUT_DIR = flag('--out', '.hale-bin');

function cmpSemver(a, b) {
  const pa = a.split('-')[0].split('.').map(Number);
  const pb = b.split('-')[0].split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  }
  return 0;
}

async function fetchWithRetry(url, init = {}, attempts = 3) {
  let lastErr;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const res = await fetch(url, { redirect: 'follow', ...init });
      if (res.status === 404 || res.status === 401 || res.status === 403 || res.ok) {
        return res;
      }
      lastErr = new Error(`HTTP ${res.status} for ${url}`);
    } catch (err) {
      lastErr = err;
    }
    if (attempt < attempts) {
      await new Promise((r) => setTimeout(r, 1000 * attempt));
    }
  }
  throw lastErr;
}

async function findLatestPublishedVersion(target) {
  const apiUrl = `https://api.github.com/repos/${REPO}/releases?per_page=100`;
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || '';
  const baseHeaders = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'hale-lang-org-ci',
  };

  let res;
  if (token) {
    res = await fetchWithRetry(apiUrl, {
      headers: { ...baseHeaders, Authorization: `Bearer ${token}` },
    });
  }
  if (!res || res.status === 401 || res.status === 403) {
    res = await fetchWithRetry(apiUrl, { headers: baseHeaders });
  }
  if (!res.ok) {
    throw new Error(`Failed to query GitHub releases (${res.status})`);
  }

  const list = await res.json();
  for (const rel of list) {
    if (rel.draft) continue;
    const m = /^v(\d+\.\d+\.\d+)$/.exec(rel.tag_name || '');
    if (!m) continue;
    const expectedAsset = `hale-${rel.tag_name}-${target}.tar.gz`;
    const hasAsset =
      Array.isArray(rel.assets) && rel.assets.some((a) => a.name === expectedAsset);
    if (hasAsset) return m[1];
  }
  throw new Error(`No published v* release found with asset for target ${target}`);
}

async function downloadReleaseArchive(version, target) {
  const tag = `v${version}`;
  const asset = `hale-${tag}-${target}.tar.gz`;
  const baseUrl = `https://github.com/${REPO}/releases/download/${tag}/${asset}`;

  const archiveRes = await fetchWithRetry(baseUrl);
  if (archiveRes.status === 404) return null;
  if (!archiveRes.ok) {
    throw new Error(`Download failed (${archiveRes.status}): ${baseUrl}`);
  }
  const archiveBuf = Buffer.from(await archiveRes.arrayBuffer());

  const shaRes = await fetchWithRetry(`${baseUrl}.sha256`);
  if (!shaRes.ok) {
    throw new Error(`Checksum download failed (${shaRes.status}): ${baseUrl}.sha256`);
  }
  const expectedSha = (await shaRes.text()).trim().split(/\s+/)[0];
  const actualSha = createHash('sha256').update(archiveBuf).digest('hex');
  if (!expectedSha || actualSha !== expectedSha) {
    throw new Error(
      `SHA-256 mismatch for ${asset}: expected ${expectedSha || '<empty>'}, got ${actualSha}`
    );
  }

  return archiveBuf;
}

async function syncResolvedVersion(version) {
  const release = {
    version,
    minor: version.split('.').slice(0, 2).join('.'),
    prerelease: version.startsWith('0.') || version.includes('-'),
  };
  await writeFile('src/generated/release.json', JSON.stringify(release, null, 2) + '\n');

  if (existsSync('src/generated/releases.json')) {
    const all = JSON.parse(await readFile('src/generated/releases.json', 'utf8'));
    const filtered = all.filter((r) => cmpSemver(r.version, version) <= 0);
    await writeFile('src/generated/releases.json', JSON.stringify(filtered, null, 2) + '\n');
  }
}

async function main() {
  const relMeta = JSON.parse(await readFile('src/generated/release.json', 'utf8'));
  let version = relMeta.version;

  let archiveBuf = await downloadReleaseArchive(version, TARGET);
  if (!archiveBuf) {
    const fallback = await findLatestPublishedVersion(TARGET);
    console.log(
      `fetch-hale: v${version} is not published on GitHub Releases yet; falling back to published release v${fallback}`
    );
    version = fallback;
    archiveBuf = await downloadReleaseArchive(version, TARGET);
    if (!archiveBuf) {
      throw new Error(`Fallback release v${version} archive missing for ${TARGET}`);
    }
    await syncResolvedVersion(version);
  }

  const tarPath = 'hale.tar.gz';
  await writeFile(tarPath, archiveBuf);
  await mkdir(OUT_DIR, { recursive: true });
  await run('tar', ['-xzf', tarPath, '-C', OUT_DIR]);
  await rm(tarPath, { force: true });

  console.log(`fetch-hale: unpacked hale v${version} (${TARGET}) into ${OUT_DIR}`);
}

main().catch((err) => {
  console.error(`fetch-hale: ${err.message || err}`);
  process.exit(1);
});
