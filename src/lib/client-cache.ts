'use client';

import type { SessionUser } from './types';

interface CacheEntry<T> {
  data: T;
  savedAt: number;
}

const memoryCache = new Map<string, CacheEntry<unknown>>();
const inflightRequests = new Map<string, Promise<unknown>>();

/**
 * Ambil data cache terakhir di memori browser (Stale-While-Revalidate)
 * agar perpindahan antar halaman langsung instan tanpa menunggu blank screen.
 */
export function getClientCache<T>(key: string, maxAgeMs = 120_000): T | null {
  const entry = memoryCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.savedAt > maxAgeMs) return null;
  return entry.data as T;
}

export function setClientCache<T>(key: string, data: T): void {
  memoryCache.set(key, { data, savedAt: Date.now() });
}

export function invalidateClientCache(prefix?: string): void {
  if (!prefix) {
    memoryCache.clear();
    return;
  }
  for (const key of Array.from(memoryCache.keys())) {
    if (key.startsWith(prefix)) {
      memoryCache.delete(key);
    }
  }
}

const AUTH_ME_KEY = 'auth:me';

/**
 * Deduplikasi & cache `/api/auth/me` di memori browser (TTL 2 menit).
 * Mencegah AppShell dan halaman aktif memanggil `/api/auth/me` berkali-kali
 * di setiap perpindahan menu.
 */
export async function fetchSessionMe(forceRefresh = false): Promise<SessionUser | null> {
  if (!forceRefresh) {
    const cached = getClientCache<SessionUser>(AUTH_ME_KEY, 120_000);
    if (cached) return cached;
  }

  const pending = inflightRequests.get(AUTH_ME_KEY);
  if (pending) {
    return pending as Promise<SessionUser | null>;
  }

  const promise = fetch('/api/auth/me', { cache: 'no-store' })
    .then((r) => r.json())
    .then((json) => {
      if (json?.ok && json.user) {
        const user = json.user as SessionUser;
        setClientCache(AUTH_ME_KEY, user);
        return user;
      }
      memoryCache.delete(AUTH_ME_KEY);
      return null;
    })
    .catch(() => null)
    .finally(() => {
      inflightRequests.delete(AUTH_ME_KEY);
    });

  inflightRequests.set(AUTH_ME_KEY, promise);
  return promise;
}

export function clearSessionCache(): void {
  memoryCache.clear();
  inflightRequests.clear();
}
