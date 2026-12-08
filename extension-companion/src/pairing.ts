import { ORIGIN } from './protocol.ts';

const BASE64URL = /^[A-Za-z0-9_-]{43}$/;

function toBase64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

export async function newPairing(id: string) {
  const verifier = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
  const state = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  const url = new URL('/extension/pair', ORIGIN);
  url.searchParams.set('extension_id', id);
  url.searchParams.set('code_challenge', toBase64Url(new Uint8Array(digest)));
  url.searchParams.set('state', state);
  return { url: url.href, state, verifier };
}

export function pairedCode(callbackUrl: string, redirectUrl: string, state: string): string | null {
  try {
    const callback = new URL(callbackUrl);
    const expected = new URL(redirectUrl);
    if (callback.origin !== expected.origin || callback.pathname !== expected.pathname ||
        callback.username || callback.password || callback.hash ||
        callback.searchParams.getAll('state').length !== 1 ||
        callback.searchParams.getAll('code').length !== 1 ||
        callback.searchParams.get('state') !== state) return null;

    const code = callback.searchParams.get('code');
    return code && BASE64URL.test(code) ? code : null;
  } catch {
    return null;
  }
}
