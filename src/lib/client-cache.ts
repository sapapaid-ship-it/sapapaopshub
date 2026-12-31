'use client';

import type { SessionUser } from './types';
import { getTodayDateWIB } from './format';

interface CacheEntry<T> {
  data: T;
  savedAt: number;
}

const memoryCache = new Map<string, CacheEntry<unknown>>();
const inflightRequests = new Map<string, Promise<unknown>>();
const SESSION_PREFIX = 'sp_swr_v1:';
const MAX_MEM_ENTRIES = 100;
const MAX_SESSION_BYTES = 1_400_000; // 1.4 MB agar katalog produk, stok, pesanan & escrow ikut tersimpan lintas klik/F5
let activePrefetchCount = 0;

function readSessionEntry<T>(key: string): CacheEntry<T> | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(`${SESSION_PREFIX}${key}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CacheEntry<T>;
    if (!parsed || typeof parsed.savedAt !== 'number') return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeSessionEntry<T>(key: string, entry: CacheEntry<T>): void {
  if (typeof window === 'undefined') return;
  // Tunda JSON.stringify ke waktu idle agar tidak pernah menghambat main-thread saat klik/render
  const schedule =
    typeof window.requestIdleCallback === 'function'
      ? (cb: () => void) => window.requestIdleCallback(cb, { timeout: 1200 })
      : (cb: () => void) => window.setTimeout(cb, 16);
  schedule(() => {
    try {
      const serialized = JSON.stringify(entry);
      if (serialized.length > MAX_SESSION_BYTES) return;
      window.sessionStorage.setItem(`${SESSION_PREFIX}${key}`, serialized);
    } catch {
      try {
        const keysToDrop: string[] = [];
        for (let i = 0; i < window.sessionStorage.length; i++) {
          const k = window.sessionStorage.key(i);
          if (k && k.startsWith(SESSION_PREFIX)) keysToDrop.push(k);
        }
        for (const k of keysToDrop.slice(0, Math.ceil(keysToDrop.length / 2))) {
          window.sessionStorage.removeItem(k);
        }
      } catch {
        // ignore
      }
    }
  });
}

/**
 * Ambil data cache terakhir di memori browser / sessionStorage (Stale-While-Revalidate)
 * agar perpindahan antar halaman & refresh (F5) tampil INSTAN 0ms tanpa blank screen.
 */
export function getClientCache<T>(key: string, maxAgeMs = 120_000): T | null {
  let entry = memoryCache.get(key) as CacheEntry<T> | undefined;
  if (!entry) {
    const fromSession = readSessionEntry<T>(key);
    if (fromSession) {
      memoryCache.set(key, fromSession);
      entry = fromSession;
    }
  }
  if (!entry) return null;
  if (Date.now() - entry.savedAt > maxAgeMs) return null;
  return entry.data;
}

export function getClientCacheAgeMs(key: string): number {
  let entry = memoryCache.get(key);
  if (!entry) {
    const fromSession = readSessionEntry(key);
    if (fromSession) {
      memoryCache.set(key, fromSession);
      entry = fromSession;
    }
  }
  if (!entry) return Number.POSITIVE_INFINITY;
  return Math.max(0, Date.now() - entry.savedAt);
}

export function setClientCache<T>(key: string, data: T): void {
  if (memoryCache.size >= MAX_MEM_ENTRIES) {
    const oldestKey = memoryCache.keys().next().value;
    if (oldestKey !== undefined) memoryCache.delete(oldestKey);
  }
  const entry: CacheEntry<T> = { data, savedAt: Date.now() };
  memoryCache.set(key, entry);
  writeSessionEntry(key, entry);
}

export function invalidateClientCache(prefix?: string): void {
  if (!prefix) {
    memoryCache.clear();
    if (typeof window !== 'undefined') {
      try {
        const toDel: string[] = [];
        for (let i = 0; i < window.sessionStorage.length; i++) {
          const k = window.sessionStorage.key(i);
          if (k && k.startsWith(SESSION_PREFIX)) toDel.push(k);
        }
        for (const k of toDel) window.sessionStorage.removeItem(k);
      } catch {
        // ignore
      }
    }
    return;
  }
  for (const key of Array.from(memoryCache.keys())) {
    if (key.startsWith(prefix)) {
      memoryCache.delete(key);
    }
  }
  if (typeof window !== 'undefined') {
    try {
      const fullPrefix = `${SESSION_PREFIX}${prefix}`;
      const toDel: string[] = [];
      for (let i = 0; i < window.sessionStorage.length; i++) {
        const k = window.sessionStorage.key(i);
        if (k && k.startsWith(fullPrefix)) toDel.push(k);
      }
      for (const k of toDel) window.sessionStorage.removeItem(k);
    } catch {
      // ignore
    }
  }
}

/**
 * Prefetch JSON secara senyap (singleflight deduplicated) saat hover menu/tab.
 * Saat user benar-benar klik 150–400ms kemudian, data sudah tersedia 0ms di cache!
 */
export function prefetchClientJson<T = unknown>(
  cacheKey: string,
  url: string,
  freshWindowMs = 60_000
): void {
  if (typeof window === 'undefined') return;
  if (getClientCacheAgeMs(cacheKey) < freshWindowMs) return;
  if (inflightRequests.has(cacheKey)) return;
  // Batasi maksimal 1 background prefetch bersamaan agar gerakan mouse di sidebar TIDAK pernah
  // membanjiri browser & Supabase dengan banyak request sekaligus!
  if (activePrefetchCount >= 1) return;

  activePrefetchCount += 1;
  const promise = fetch(url, { cache: 'no-store' })
    .then((r) => (r.ok ? r.json() : null))
    .then((json: (T & { ok?: boolean }) | null) => {
      if (json && json.ok !== false) {
        setClientCache(cacheKey, json);
      }
      return json;
    })
    .catch(() => null)
    .finally(() => {
      activePrefetchCount = Math.max(0, activePrefetchCount - 1);
      inflightRequests.delete(cacheKey);
    });

  inflightRequests.set(cacheKey, promise);
}

/**
 * Pre-warm data API utama berdasarkan path menu sidebar saat mouse hover / focus.
 */
export function prefetchRouteData(href: string): void {
  if (typeof window === 'undefined') return;
  const todayWib = getTodayDateWIB();
  const ym = todayWib.slice(0, 7);

  if (href === '/') {
    const qs = new URLSearchParams({
      start_date: todayWib,
      end_date: todayWib,
      store: 'all',
    }).toString();
    prefetchClientJson(`dashboard:${qs}`, `/api/dashboard?${qs}`, 45_000);
  } else if (href === '/pesanan') {
    const qs = new URLSearchParams({
      period: '7d',
      stage: 'semua',
      channel: 'all',
      courier: 'all',
      payment: 'all',
      print_status: 'all',
      sub_status: 'all',
      content: 'all',
      sort: 'newest',
      q: '',
      page: '1',
      limit: '30',
    }).toString();
    prefetchClientJson(`seller-center:${qs}`, `/api/orders/seller-center?${qs}`, 45_000);
  } else if (href === '/resi') {
    prefetchClientJson('resi:workflow:full', '/api/resi/workflow', 45_000);
  } else if (href === '/produk') {
    prefetchClientJson('produk:mp-catalog:v1', '/api/produk/mp-catalog', 60_000);
  } else if (href === '/produk-bulk') {
    prefetchClientJson('produk:mp-catalog:v1', '/api/produk/mp-catalog', 60_000);
  } else if (href === '/chat-ulasan') {
    prefetchClientJson('chat-ulasan:inbox:v1', '/api/chat-ulasan', 45_000);
  } else if (href === '/promo') {
    prefetchClientJson('promo:live:v1', '/api/promo', 45_000);
  } else if (href === '/performa-toko') {
    prefetchClientJson('performa-toko:v1', '/api/performa-toko', 60_000);
  } else if (href === '/stok') {
    prefetchClientJson('stock:list', '/api/stock', 60_000);
  } else if (href === '/keuangan') {
    prefetchClientJson(`keuangan:month:${ym}`, `/api/keuangan?month=${ym}`, 60_000);
  } else if (href === '/biaya') {
    prefetchClientJson('biaya:main', '/api/biaya', 60_000);
  } else if (href === '/operasional') {
    prefetchClientJson('operasional:main', '/api/operations', 60_000);
  } else if (href === '/integrasi') {
    prefetchClientJson('integrasi:stores', '/api/integrasi/stores', 60_000);
  } else if (href === '/konveksi') {
    prefetchClientJson('konveksi:all', '/api/konveksi', 60_000);
  } else if (href === '/settlement') {
    prefetchClientJson('settlement:live:14:latest', '/api/settlement?days=14', 60_000);
  } else if (href === '/retur') {
    prefetchClientJson('retur:live:v1', '/api/retur', 45_000);
  } else if (href === '/ads') {
    prefetchClientJson('ads:dashboard:7d', '/api/ads/dashboard?days=7', 60_000);
  } else if (href === '/rekonsiliasi') {
    prefetchClientJson('rekonsiliasi:all:all', '/api/rekonsiliasi?channel=all&store=all', 60_000);
  } else if (href === '/fulfillment') {
    prefetchClientJson('fulfillment:manifest', '/api/fulfillment/manifest', 45_000);
  } else if (href === '/crm') {
    prefetchClientJson('crm:customers:all', '/api/crm/customers', 60_000);
  } else if (href === '/users') {
    prefetchClientJson('users:list', '/api/users', 60_000);
  }
}

const AUTH_ME_KEY = 'auth:me';

/**
 * Deduplikasi & cache `/api/auth/me` di memori + sessionStorage (TTL 5 menit).
 * Mencegah AppShell dan halaman aktif memanggil `/api/auth/me` berkali-kali
 * di setiap perpindahan menu.
 */
export async function fetchSessionMe(forceRefresh = false): Promise<SessionUser | null> {
  if (!forceRefresh) {
    const cached = getClientCache<SessionUser>(AUTH_ME_KEY, 300_000);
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
      invalidateClientCache(AUTH_ME_KEY);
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
  invalidateClientCache();
  inflightRequests.clear();
}
