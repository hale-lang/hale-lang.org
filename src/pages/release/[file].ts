// /release/pubkey: the release key as a file (SPKI PEM), the one the
// installer carries. Not built while the installer carries none, nor when
// public/release/pubkey is there already: that file is served as it is,
// and releaseKey() fails the build if it is not the installer's key.
import type { APIRoute } from 'astro';
import { keyFile, releaseKey } from '../../lib/release-key';

export function getStaticPaths() {
  return releaseKey() && keyFile() === null ? [{ params: { file: 'pubkey' } }] : [];
}

export const GET: APIRoute = () =>
  new Response(releaseKey()!.pem, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
