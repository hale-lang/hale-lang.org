// The release key the installer carries, read from public/install.sh's key
// block at build time, so /keys and /release/pubkey publish exactly the key
// the installer checks a download against. Empty until the key exists.
import { readFileSync } from 'node:fs';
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

export function releaseKey(): ReleaseKey | null {
  const script = readFileSync(join(process.cwd(), 'public/install.sh'), 'utf8');
  const pem = /^HALE_RELEASE_PUBKEY='([^']*)'/m.exec(script)?.[1].trim() ?? '';
  if (!pem) return null;
  const body = /-----BEGIN PUBLIC KEY-----([\s\S]*?)-----END PUBLIC KEY-----/.exec(pem);
  if (!body) throw new Error('public/install.sh: HALE_RELEASE_PUBKEY is not a PEM public key');
  const der = Buffer.from(body[1].replace(/\s+/g, ''), 'base64');
  const fingerprint = createHash('sha256').update(der).digest('hex');
  const verifierTag = /^HALE_VERIFY_TAG='([^']*)'/m.exec(script)?.[1] ?? '';
  return { pem: pem + '\n', fingerprint, keyId: fingerprint.slice(0, 16), verifierTag };
}
