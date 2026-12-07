// /release/pubkey: the release key as a file (SPKI PEM), the one the
// installer carries. Not built while the installer carries none.
import type { APIRoute } from 'astro';
import { releaseKey } from '../../lib/release-key';

export function getStaticPaths() {
  return releaseKey() ? [{ params: { file: 'pubkey' } }] : [];
}

export const GET: APIRoute = () =>
  new Response(releaseKey()!.pem, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
