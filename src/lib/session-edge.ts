import { SessionUser } from './types';

export const SESSION_COOKIE_NAME = 'sapapa_session';

function getAuthSecret(): string {
  const secret = process.env.AUTH_SECRET?.trim();
  if (secret && secret.length >= 16) return secret;
  if (process.env.NODE_ENV === 'production') {
    throw new Error('AUTH_SECRET environment variable must be configured in production.');
  }
  return 'sapapa-dev-fallback-secret-change-in-production-32chars';
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(str: string): Uint8Array {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(padded);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();
let cachedHmacSecret = '';
let cachedHmacKeyPromise: Promise<CryptoKey> | null = null;

async function getHmacKey(): Promise<CryptoKey> {
  const secret = getAuthSecret();
  if (cachedHmacKeyPromise && cachedHmacSecret === secret) {
    return cachedHmacKeyPromise;
  }
  cachedHmacSecret = secret;
  cachedHmacKeyPromise = crypto.subtle.importKey(
    'raw',
    TEXT_ENCODER.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify']
  );
  return cachedHmacKeyPromise;
}

export async function signSessionToken(user: Omit<SessionUser, 'exp'>): Promise<string> {
  const payload: SessionUser = {
    ...user,
    exp: Date.now() + 7 * 24 * 60 * 60 * 1000, // 7 hari
  };
  const payloadB64 = toBase64Url(TEXT_ENCODER.encode(JSON.stringify(payload)));
  const key = await getHmacKey();
  const sig = await crypto.subtle.sign('HMAC', key, TEXT_ENCODER.encode(payloadB64));
  const sigB64 = toBase64Url(new Uint8Array(sig));
  return `${payloadB64}.${sigB64}`;
}

export async function verifySessionToken(
  token: string | undefined | null
): Promise<SessionUser | null> {
  if (!token || !token.includes('.')) return null;
  const [payloadB64, sigB64] = token.split('.');
  if (!payloadB64 || !sigB64) return null;

  try {
    const key = await getHmacKey();
    const sigBytes = fromBase64Url(sigB64);
    const valid = await crypto.subtle.verify(
      'HMAC',
      key,
      sigBytes.buffer as ArrayBuffer,
      TEXT_ENCODER.encode(payloadB64)
    );
    if (!valid) return null;

    const payload = JSON.parse(TEXT_DECODER.decode(fromBase64Url(payloadB64))) as SessionUser;
    if (!payload.exp || payload.exp < Date.now()) return null;
    if (!payload.role || !payload.username) return null;
    return payload;
  } catch {
    return null;
  }
}
