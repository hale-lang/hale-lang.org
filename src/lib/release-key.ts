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

// An ML-DSA-65 SubjectPublicKeyInfo, as the hale repository's tooling
// writes it: this fixed header (algorithm 2.16.840.1.101.3.4.3.18, no
// parameters, then the BIT STRING) and the 1952-byte key.
const MLDSA65_SPKI_HEADER = Buffer.from('308207b2300b0609608648016503040312038207a100', 'hex');
const MLDSA65_SPKI_LENGTH = MLDSA65_SPKI_HEADER.length + 1952;

/**
 * The DER of the one ML-DSA-65 public key in <pem>. Anything else (empty,
 * truncated, another algorithm, or more than one key) fails the build,
 * naming <where>: the site never publishes a key a reader cannot use.
 */
function mldsa65(pem: string, where: string): Buffer {
  const blocks = pem.match(/-----BEGIN /g)?.length ?? 0;
  const body = /^\s*-----BEGIN PUBLIC KEY-----([A-Za-z0-9+/=\s]*)-----END PUBLIC KEY-----\s*$/.exec(pem);
  const der = body ? Buffer.from(body[1].replace(/\s+/g, ''), 'base64') : null;
  if (blocks !== 1 || !der || der.length !== MLDSA65_SPKI_LENGTH
      || !der.subarray(0, MLDSA65_SPKI_HEADER.length).equals(MLDSA65_SPKI_HEADER)) {
    throw new Error(`${where} is not one ML-DSA-65 public key (PEM, SubjectPublicKeyInfo)`);
  }
  return der;
}

/**
 * public/release/pubkey, when the key file was put there by hand (the hale
 * repository's `release-key.sh generate` says to copy it there); null when
 * absent. It must hold one ML-DSA-65 public key whether or not the
 * installer carries one yet. It is served as it is, so the /release/pubkey
 * route stands aside.
 */
export function keyFile(): { pem: string; der: Buffer } | null {
  const path = join(process.cwd(), 'public/release/pubkey');
  if (!existsSync(path)) return null;
  const pem = readFileSync(path, 'utf8');
  return { pem, der: mldsa65(pem, 'public/release/pubkey') };
}

export function releaseKey(): ReleaseKey | null {
  const script = readFileSync(join(process.cwd(), 'public/install.sh'), 'utf8');
  const pem = /^HALE_RELEASE_PUBKEY='([^']*)'/m.exec(script)?.[1].trim() ?? '';
  if (!pem) return null;
  const key = mldsa65(pem, 'public/install.sh: HALE_RELEASE_PUBKEY');
  // a key file beside the installer's key must be the same key: the site
  // never publishes two
  const file = keyFile();
  if (file !== null && !file.der.equals(key)) {
    throw new Error('public/release/pubkey is not the key public/install.sh carries (HALE_RELEASE_PUBKEY)');
  }
  const fingerprint = createHash('sha256').update(key).digest('hex');
  const verifierTag = /^HALE_VERIFY_TAG='([^']*)'/m.exec(script)?.[1] ?? '';
  return { pem: pem + '\n', fingerprint, keyId: fingerprint.slice(0, 16), verifierTag };
}
