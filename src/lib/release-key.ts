// The release key the installer carries, read from public/install.sh's key
// block at build time, so /keys and /release/pubkey publish exactly the key
// the installer checks a download against. Empty until the key exists.
import { existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';

export interface ReleaseKey {
  pem: string;
  /** sha256 of the key's SPKI DER, hex */
  fingerprint: string;
  /** the first 8 bytes of the fingerprint, as `hale-verify` names the key */
  keyId: string;
  /** the release whose `hale-verify` the installer pins */
  verifierTag: string;
}

/** The DER inside a PEM public key, or null when it holds none. */
function der(pem: string): Buffer | null {
  const body = /-----BEGIN PUBLIC KEY-----([\s\S]*?)-----END PUBLIC KEY-----/.exec(pem);
  return body ? Buffer.from(body[1].replace(/\s+/g, ''), 'base64') : null;
}

/**
 * public/release/pubkey, when the key file was put there by hand (the hale
 * repository's `release-key.sh generate` says to copy it there); null when
 * absent. It is served as it is, so the /release/pubkey route stands aside.
 */
export function keyFile(): string | null {
  const path = join(process.cwd(), 'public/release/pubkey');
  return existsSync(path) ? readFileSync(path, 'utf8') : null;
}

export function releaseKey(): ReleaseKey | null {
  const script = readFileSync(join(process.cwd(), 'public/install.sh'), 'utf8');
  const pem = /^HALE_RELEASE_PUBKEY='([^']*)'/m.exec(script)?.[1].trim() ?? '';
  if (!pem) return null;
  const key = der(pem);
  if (!key) throw new Error('public/install.sh: HALE_RELEASE_PUBKEY is not a PEM public key');
  // a key file beside the installer's key must be the same key: the site
  // never publishes two
  const file = keyFile();
  if (file !== null && ((file.match(/-----BEGIN /g) ?? []).length !== 1 || !der(file)?.equals(key))) {
    throw new Error('public/release/pubkey is not the key public/install.sh carries (HALE_RELEASE_PUBKEY), alone');
  }
  const fingerprint = createHash('sha256').update(key).digest('hex');
  const verifierTag = /^HALE_VERIFY_TAG='([^']*)'/m.exec(script)?.[1] ?? '';
  return { pem: pem + '\n', fingerprint, keyId: fingerprint.slice(0, 16), verifierTag };
}
